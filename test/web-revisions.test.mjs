import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { contentDigest } from '../lib/assurance.mjs';
import { handoffInstructions, planReactHandoff, seedReactFrontend } from '../lib/react-handoff.mjs';
import { reactPage, reactStyles, withReactBaseline } from '../lib/react-prototype.mjs';
import { fingerprint, paths } from '../lib/stage-files.mjs';
import { prototypeLocales } from '../lib/stage-prototype.mjs';
import { validateReactReuse } from '../lib/stage-ui.mjs';
import {
  assertWebRevision, reviewRevisions, validateLiveTrials, validateRevisionReview, verifyDeliveryRevision, webRevision,
} from '../lib/web-revisions.mjs';
import { approvalTrial } from '../test-support/approval-trial.mjs';

const run = { mode: 'new', protocolVersion: 33, platforms: ['web'], planDigest: 'a'.repeat(64) };
const old = { ...run, protocolVersion: 32 };

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-version-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const put = async (path, value) => {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const { catalog, plan, trials } = approvalTrial();
  const current = { ...run, webTasks: { inputs: plan.inputs, trialDigest: contentDigest(trials) } };
  const theme = 'src/approved/theme.css';
  const architecture = { targets: [{ platform: 'web', workspace: '.' }],
    uiSurfaces: [{ platform: 'web', surface: 'product', entryFile: 'src/main.jsx', tokenSource: theme }] };
  const owner = { frontend: ['src'], backend: [] };
  await put(paths.webCompositions, plan);
  await put(paths.webTrials, trials);
  const source = reactPage('queue');
  await put(paths.prototypeIndex, { images: [{ pageId: 'queue', platform: 'web', source }], supportFiles: [reactStyles] });
  await put(paths.prototype + '/_tokens.css', 'main { color: black }');
  const jsx = 'export default function Queue() { const label = "Ready"; return <main>{label}</main> }';
  await put(source, jsx);
  const handoff = await planReactHandoff(cwd, architecture, catalog, owner);
  await seedReactFrontend(cwd, handoff);
  const file = handoff.pages[0].file;
  const entry = 'import "./approved/theme.css"; import View from "./approved/queue";' +
    'import LocaleRoot from "./approved/LocaleRoot";export default () => <LocaleRoot page={View}/>;';
  await put('src/main.jsx', entry);
  await put(file, jsx.replaceAll('label', 'status'));
  const validate = (version = current) => validateReactReuse(cwd, architecture, catalog, owner, version);
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', ['add', 'src'], { cwd });
  return { cwd, put, current, theme, validate, handoff, file };
}

test('a local rename can ship only through the task protocol and a reachable locale root', async t => {
  const { validate, put, theme, handoff } = await setup(t);
  await assert.rejects(validate(old), /differs/);
  await assert.rejects(validate({ ...run, mode: 'incremental', reuseReactViews: true }), /differs/);
  const [change] = await validate();
  assert.equal(change.changed, true);
  assert.notEqual(change.approved, change.shipping);
  assert.match(handoffInstructions(run), /Evolve only the shipping page JSX/);
  assert.match(handoffInstructions(old), /Do not redraw/);
  await put('src/main.jsx', 'import "./approved/theme.css";import Page from "./approved/queue";export default () => <Page/>;');
  await assert.rejects(validate(), /LocaleRoot/);
  await put(theme, 'main { color: red }');
  await assert.rejects(validate(), /differs/);
  await put(theme, 'main { color: black }');
  await put(handoff.adapter, 'export default function Broken(){}');
  await assert.rejects(validate(), /locale adapter changed/);
});

test('an import preserves reviewed shipping edits and rejects later customizations and stale trial plans', async t => {
  const { cwd, current, validate, put, file, handoff } = await setup(t);
  const revision = await webRevision(cwd, current, await validate());
  const source = reactPage('queue');
  const names = [paths.webTrials, paths.webCompositions, paths.prototypeIndex, source];
  const files = Object.fromEntries(await fingerprint(cwd, names));
  await put(paths.freeze, JSON.stringify({ version: 1, runId: 'studio', files }) + '\n');
  revision.planDigest = (await fingerprint(cwd, [paths.freeze])).get(paths.freeze);
  const report = { passed: true, webRevision: revision, review: {
    passed: true, revisionReview: [{ id: 'queue', blocker: false }],
  } };
  await put(paths.verification, report);
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const save = () => {
    git('add', '-f', '.');
    git('commit', '-qm', 'Review queue');
    return git('rev-parse', 'HEAD');
  };
  const resume = baseCommit => withReactBaseline(cwd, { ...run, mode: 'incremental', baseCommit });
  const base = save();
  const read = () => readFile(join(cwd, file), 'utf8');
  const previous = await read();
  const seed = async id => seedReactFrontend(cwd, handoff, id, (await resume(id)).webBaseline.revisions);
  await put(source, 'export default function NextQueue() { return <main>Updated</main> }');
  await seed(base);
  assert.equal(await read(), previous);
  await put(file, previous + ' // customization');
  await assert.rejects(seed(base), /customized/);
  await assert.rejects(seed(save()), /customized/);
  assert.equal(await read(), previous + ' // customization');
  await put(paths.verification, { ...report, review: { passed: true } });
  await assert.rejects(resume(save()), /Unreviewed/);
  await put(paths.verification, report);
  await put(paths.webTrials, { version: 1, trials: [] });
  await assert.rejects(resume(save()), /changed after review/);
  assert.equal((await resume(base)).webBaseline.trials.length, 1);
});

test('the reviewed product includes the router even if the approved page bytes are unchanged', async t => {
  const { cwd, current, validate, put } = await setup(t);
  const get = async () => webRevision(cwd, current, await validate());
  const revision = await get();
  assert.deepEqual(revision.pages[0].trials, ['approve']);
  const tasks = [390, 1440].map(width => ({ width, id: 'approve', passed: true }));
  const evidence = [{ kind: 'web-task', passed: true, tasks }];
  assert.throws(() => validateLiveTrials(revision, []), /task execution/);
  assert.throws(() => validateLiveTrials(revision, [{ ...evidence[0], tasks: [tasks[0], tasks[0]] }]), /Incomplete/);
  const report = { webRevision: revision, passed: true, evidence, testedCommit: 'initial', review: {
    passed: true, revisionReview: [{ id: 'queue', desktop: 'Same', narrow: 'Same', behavior: 'Selected B', blocker: false }],
  } };
  const deliver = async data => verifyDeliveryRevision(cwd, { ...current, verification: report }, data, await get());
  await deliver(report);
  await assert.rejects(deliver({ ...report, testedCommit: 'other' }), /verified Web revision/);
  await assert.rejects(deliver({ ...report, review: { ...report.review, revisionReview: [] } }), /Unreviewed/);
  await put('src/main.jsx', 'import "./approved/theme.css";import View from "./approved/queue";' +
    'import Root from "./approved/LocaleRoot";export default () => <Root page={View} hidden/>;');
  assert.equal((await get()).pages[0].shipping, revision.pages[0].shipping);
  await assert.rejects(assertWebRevision(cwd, revision), /product changed/);
  await assert.rejects(deliver(report), /verified Web revision/);
});

test('every changed page requires paired bilingual captures and an explicit evidence-based review', () => {
  const pages = ['queue', 'review'].map(id => ({ id, platform: 'web', surface: 'product', file: id + '.jsx' }));
  assert.deepEqual(prototypeLocales(pages, run), ['queue', 'review']);
  assert.deepEqual(prototypeLocales(pages, old), ['queue']);
  const shots = [];
  for (const { id } of pages) for (const locale of ['en', 'zh']) for (const viewport of ['desktop', 'narrow']) {
    for (const source of ['web-e2e', 'frozen-prototype']) shots.push({ pageId: id, source, locale, viewport, path: id + '.png' });
  }
  const base = { properties: {}, required: [] };
  assert.equal(reviewRevisions(base, [], []), base);
  assert.throws(() => reviewRevisions(base, pages, shots.slice(1)), /Unpaired/);
  assert.deepEqual(reviewRevisions(base, pages, shots).required, ['revisionReview']);
  const entries = pages.map(({ id }) => ({ id, desktop: 'Wide list', narrow: 'Compact list', behavior: 'Approve B', blocker: false }));
  const checked = findings => validateRevisionReview(pages, entries, findings, shots);
  assert.deepEqual(checked([]), entries);
  assert.throws(() => validateRevisionReview(pages, entries.slice(1), [], shots), /each revised/);
  entries[1].blocker = true;
  assert.throws(() => checked([{ evidencePath: 'queue.jsx' }]), /page evidence/);
  assert.equal(checked([{ screenshotPath: 'review.png' }])[1].blocker, true);
});

test('only a cited UI blocker permits a scoped stylesheet and the reviewed bytes stay bound', async t => {
  const { cwd, put, current, validate, file, theme } = await setup(t);
  const version = { ...current, protocolVersion: 34 };
  const revision = await webRevision(cwd, version, await validate(version));
  const finding = { kind: 'ui', criterionId: 'row-contrast', evidencePath: file, screenshotPath: 'queue.png' };
  const evidence = [{ kind: 'web-e2e', passed: true, snapshots: [{ path: 'queue.png', pageId: 'queue' }] }];
  const report = { webRevision: revision, commandsPassed: true, passed: false, evidence,
    review: { passed: false, findings: [finding] } };
  const retry = verification => validate({ ...version, verification });
  const style = file.replace('.jsx', '.repair.css');
  const css = '@scope ([data-af-page="queue"]) { @media(max-width:500px) { strong { color: navy } } }';
  await put(style, css);
  for (const attempt of [
    undefined, { ...report, commandsPassed: false }, { ...report, webRevision: { ...revision, planDigest: 'another' } },
    { ...report, review: { passed: false, suggestions: [finding], findings: [] } },
    { ...report, review: { passed: false, findings: [{ ...finding, kind: 'functional' }] } },
    { ...report, review: { passed: false, findings: [{ ...finding, screenshotPath: 'other.png' }] } },
  ]) await assert.rejects(retry(attempt), /No blocking UI finding/);
  await assert.rejects(retry(report), /Import the scoped repair/);
  await put(file, 'import "./queue.repair.css";\n' + await readFile(join(cwd, file), 'utf8'));
  for (const invalid of [css + ' body{}', css.replace('"queue"', '"other"'), css.replace('@media(max-width:500px)', '@font-face')]) {
    await put(style, invalid);
    await assert.rejects(retry(report), /scope|Unsupported repair rule/);
  }
  await put(style, css);
  const [repaired] = await retry(report);
  assert.equal(repaired.visualRepair.previous, revision.pages[0].shipping);
  assert.deepEqual(repaired.visualRepair.criteria, ['row-contrast']);
  assert.equal(repaired.visualRepair.style.digest, (await fingerprint(cwd, [style])).get(style));
  const accepted = { ...report, passed: true, review: { passed: true }, webRevision: { ...revision, pages: [repaired] } };
  assert.deepEqual(await retry(accepted), [repaired]);
  await put(theme, 'main { color: green }');
  await assert.rejects(retry(report), /differs from approved/);
  await put(theme, 'main { color: black }');
  await put(style, css.replace('navy', 'blue'));
  await assert.rejects(retry(accepted), /Unreviewed visual repair/);
  const failed = { ...accepted, passed: false, commandsPassed: false, evidence: [{ kind: 'visual-repair', passed: false }] };
  assert.notEqual((await retry(failed))[0].visualRepair.style.digest, repaired.visualRepair.style.digest);
});
