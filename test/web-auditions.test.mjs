import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { contentDigest } from '../lib/assurance.mjs';
import { applyEdits, numberedViews } from '../lib/audition-edits.mjs';
import { trialSheet } from '../lib/audition-playback.mjs';
import { publishAuditions, verifyAuditions } from '../lib/audition-proof.mjs';
import { compileStyles, reactComponents, reactPage, reactStyles } from '../lib/react-prototype.mjs';
import { paths, readJSON } from '../lib/stage-files.mjs';
import { MAX_ARTIFACT_BYTES } from '../lib/store.mjs';
import { auditionTasks, replayAssembly } from '../lib/web-auditions.mjs';
import { approvalTrial } from '../test-support/approval-trial.mjs';
import { ballot } from '../test-support/audience-ballot.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

test('high-detail desktop evidence fits the console without cropping a task state', async () => {
  const raw = { width: 1440, height: 900, channels: 3 };
  const pixels = Buffer.alloc(raw.width * raw.height * raw.channels);
  let seed = 739;
  for (let i = 0; i < pixels.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    pixels[i] = seed & 255;
  }
  const levels = [15, 120, 230];
  const frames = [];
  for (const level of levels) {
    pixels.fill(level, 0, 12 * raw.width * raw.channels);
    frames.push(await sharp(pixels, { raw }).png().toBuffer());
  }
  const bytes = await trialSheet(frames, raw);
  assert.ok(bytes.length <= MAX_ARTIFACT_BYTES);
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1440, 2700]);
  for (const [i, level] of levels.entries()) {
    assert.ok(Math.abs(data[(900 * i + 4) * info.width * info.channels] - level) < 5);
  }
});

function view({ name = 'Queue', wrong = false } = {}) {
  return `
export default function ${name}({ runtime }) {
  return <main data-af-page="queue"><h1>${name}</h1>
    <output aria-label="Pending">{runtime.records.filter(row => row.state === 'pending').length}</output>
    {runtime.records.slice().reverse().map((row, i) =>
      <button key={row.key} disabled={row.state !== 'pending'}
        onClick={() => runtime.commit(${wrong ? 'runtime.records[i].key' : 'row.key'}, row.version, 'approved')}>
        Approve {row.label}
      </button>)}
  </main>;
}`;
}

const grade = { desktop: 'Distinct rows', narrow: 'Actions visible next to the image',
  clarity: 4, continuity: 5, craft: 4, blocker: '' };
const decision = { distinct: true, comparison: 'A clear side-by-side comparison',
  first: grade, second: grade, winner: 'first' };

async function workspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-auditions-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { plan, trials, catalog } = approvalTrial();
  const run = { id: plan.runId, mode: 'new', platforms: ['web'], protocolVersion: 33 };
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  const put = (name, data) => writeFile(join(cwd, name), typeof data === 'string' ? data : JSON.stringify(data));
  await put(paths.design, 'An ink and paper studio review.');
  await put(paths.webCompositions, plan);
  await put(paths.webTrials, trials);
  await put(paths.pages, catalog);
  await put(paths.prototypeIndex, { version: 1, images: [] });
  await put(paths.tokens, { color: { accent: '#053959' }, typography: { sizes: { body: 16 } } });
  await put(reactStyles, 'body { font: 20px system-ui }');
  await put(reactPage('queue'), view());
  await compileStyles(cwd, ['queue']);
  return { input: { cwd, catalog, run, webTasks: plan, webTrials: trials }, put };
}

const alternative = wrong => ({ pages: [{ pageId: 'queue', jsx: view({ name: 'ContactSheet', wrong }) }],
  css: ':scope { background: #004477; color: white; display:grid; padding: 20px; gap: 1rem }' });

test('compact alternatives use original coordinates, respect page boundaries and preserve untouched sources', () => {
  const pages = ['list', 'detail', 'audit'].map(pageId => ({ pageId, jsx: ['a', 'b', 'c', 'd', pageId, ''].join('\n') }));
  const source = { pages, css: '' };
  const input = numberedViews(source);
  assert.deepEqual(input[1], { pageId: 'detail', sameAs: 'list', lines: ['5 detail'] });
  assert.equal(numberedViews({ pages: [{ pageId: 'large', jsx: 'x'.repeat(180001) }] }), undefined);
  const change = (pageIds, from, to, replacement = '') => ({ pageIds, from, to, replacement });
  const edit = (...edits) => applyEdits(source, { edits, css: '' });
  const updated = edit(change(['list'], 4, 4), change(['list', 'detail'], 1, 2, 'new\ntext\nhere'));
  assert.deepEqual(updated.pages.map(page => page.jsx),
    ['new\ntext\nhere\nc\nlist\n', 'new\ntext\nhere\nc\nd\ndetail\n', pages[2].jsx]);
  assert.equal(pages[0].jsx, 'a\nb\nc\nd\nlist\n');
  assert.throws(() => edit(change(['outside'], 1, 1)), /Invalid page/);
  assert.throws(() => edit(change(['detail'], 3, 7)), /line range/);
  assert.throws(() => edit(change(['detail'], 3, 2)), /line range/);
  assert.throws(() => edit(change(['list'], 1, 3), change(['list'], 3, 4)), /Overlapping/);
  assert.throws(() => edit(change(['list', 'detail'], 1, 5)), /same lines/);
  assert.throws(() => edit(change(['list'], 1, 6)), /Invalid edited/);
  assert.throws(() => edit(change(['list'], 2, 2, 'b')), /Change the interaction/);
});

test('only working alternatives reach the blind judge, winning JSX ships into the draft, and edits require a replay',
  { skip: chromiumUnavailable }, async t => {
    const { input, put } = await workspace(t);
    const { cwd, run, webTasks, webTrials } = input;
    let tries = 0, reviews = 0;
    const callModel = async (pass, { parseResponse, prompt, images, sandbox, imageGeneration }) => {
      assert.equal(sandbox, 'read-only');
      assert.equal(imageGeneration, false);
      if (pass === 'web-task-alternative') {
        assert.doesNotMatch(prompt, /export default function Queue/);
        if (++tries === 2) assert.match(prompt, /failed at records/);
        return parseResponse(alternative(tries === 1));
      }
      assert.equal(pass, 'web-task-judge');
      reviews++;
      assert.doesNotMatch(prompt, /ContactSheet|runtime\.|export default|function Queue/);
      assert.equal(images.length, 4);
      const first = await sharp(images[0]).metadata();
      assert.deepEqual([first.width, first.height], [1440, 2700]);
      const narrow = await sharp(images[3]).metadata();
      assert.deepEqual([narrow.width, narrow.height], [390, 2532]);
      const pixel = await sharp(images[0]).extract({ left: 17, top: 17, width: 1, height: 1 }).raw().toBuffer();
      return parseResponse({ ...decision, winner: pixel[0] < 100 ? 'first' : 'second' });
    };
    const comparison = await auditionTasks(input, { callModel });
    assert.equal(tries, 2);
    assert.equal(reviews, 1);
    assert.equal(comparison.changed, true);
    assert.match(await readFile(join(cwd, reactPage('queue')), 'utf8'), /function ContactSheet/);
    assert.match(await readFile(join(cwd, reactStyles), 'utf8'), /@scope \(\[data-af-page="queue"\]\)/);
    await compileStyles(cwd, ['queue']);
    await replayAssembly(input, comparison);
    const capture = { artifacts: [], checkpointPaths: [] };
    run.webTasks = await publishAuditions(input, comparison.report, comparison.files, capture);
    assert.equal(capture.artifacts.filter(f => f.kind === 'image').length, 6);
    const { sheets } = run.webTasks.comparisons[0];
    assert.deepEqual(sheets.map(s => s.path), capture.artifacts.filter(f => f.kind === 'image').map(f => f.path));
    assert.deepEqual(sheets.map(s => [s.view, s.width]),
      ['first', 'second', 'final'].flatMap(view => [[view, 1440], [view, 390]]));
    const check = () => verifyAuditions(cwd, run, webTasks, webTrials);
    const { report, files } = await check();
    assert.equal(report.groups[0].failures.length, 1);
    assert.ok(report.groups[0].final.observations.every(row => row.reordered === true));
    assert.equal(files.length, 9);
    await put(reactPage('queue'), view({ name: 'Revised', wrong: true }));
    await assert.rejects(check(), /Stale task proof/);
    const revision = await auditionTasks(input, { feedback: 'Larger gallery' });
    assert.equal(revision.changed, false);
    await assert.rejects(replayAssembly(input, revision), /failed at records/);
    // The last slot works on the original A,B seed and fails on B,A.
    await put(reactPage('queue'), view().replace('commit(row.key', 'commit(runtime.records.at(-1).key'));
    await assert.rejects(replayAssembly(input, revision), /After reordering.*failed at records/);
    await put(reactPage('queue'), view({ name: 'Revised' }));
    await replayAssembly(input, revision);
    const next = await publishAuditions(input, revision.report, revision.files, capture);
    assert.notEqual(next.auditionDigest, run.webTasks.auditionDigest);
    await assert.rejects(check(), /changed after approval/);
    run.webTasks = next;
    await check();
    const old = await readJSON(cwd, paths.webAuditions);
    assert.equal(old.previous, contentDigest(comparison.report));
    await put(old.groups[0].candidates[0].observations[0].evidence.path, 'replaced');
    await assert.rejects(check(), /Stale task proof/);
  });

test('near duplicates, unauthorized styles and failed judges never overwrite the original draft',
  { skip: chromiumUnavailable }, async t => {
    const { input } = await workspace(t);
    const callModel = async (pass, { parseResponse }) => {
      if (pass === 'web-task-alternative') return parseResponse(alternative(false));
      return parseResponse({ ...decision, distinct: false });
    };
    await assert.rejects(auditionTasks(input, { callModel }), /No distinct/);
    await assert.rejects(auditionTasks(input, { callModel: async () =>
      ({ ...alternative(false), css: '@import "elsewhere.css";' }) }), /Only responsive/);
    await assert.rejects(auditionTasks(input, { callModel: async () =>
      ({ ...alternative(false), pages: [{ pageId: 'outside', jsx: view() }] }) }), /assigned view/);
    assert.equal(await readFile(join(input.cwd, reactPage('queue')), 'utf8'), view());
  });

test('a superseded generation cannot publish a late winning candidate', { skip: chromiumUnavailable }, async t => {
  const { input, put } = await workspace(t);
  const callModel = async pass => {
    if (pass === 'web-task-alternative') return alternative(false);
    await put(reactPage('queue'), view({ name: 'Newer' }));
    return decision;
  };
  await assert.rejects(auditionTasks(input, { callModel }), /inputs changed/);
  assert.match(await readFile(join(input.cwd, reactPage('queue')), 'utf8'), /function Newer/);
});

test('consumer design skips a second competition and still proves every live step and reordered record',
  { skip: chromiumUnavailable }, async t => {
    const { input, put } = await workspace(t);
    const { cwd, run, webTasks, webTrials } = input;
    run.protocolVersion = 34;
    Object.assign(webTasks.tasks[0], { market: 'toc', exploration: 'visual' });
    const components = 'export const Title = () => <h1>Queue</h1>';
    await put(reactComponents, components);
    await put(paths.prototypeIndex, { version: 1, images: [], supportFiles: [reactComponents] });
    await put(reactPage('queue'), 'import {Title} from "./_components.jsx";' + view().replace('<h1>Queue</h1>', '<Title/>'));
    await put(paths.webCompositions, webTasks);
    const result = await auditionTasks(input, { callModel: () => assert.fail('No second contest') });
    assert.equal(result.changed, false);
    assert.deepEqual(result.report.groups[0], { id: 'approve', mode: 'replay', candidates: [] });
    await replayAssembly(input, result);
    const capture = { artifacts: [], checkpointPaths: [] };
    run.webTasks = await publishAuditions(input, result.report, result.files, capture);
    const display = run.webTasks.comparisons[0];
    assert.equal(display.mode, 'replay');
    assert.ok(!display.winner);
    assert.deepEqual(display.sheets.map(s => [s.view, s.width]), [['final', 1440], ['final', 390]]);
    const { report, files } = await verifyAuditions(cwd, run, webTasks, webTrials);
    assert.equal(files.length, 3);
    assert.ok(report.groups[0].final.observations.every(row => row.records && row.reordered));
    await put(reactComponents, components + '\n// changed');
    await assert.rejects(verifyAuditions(cwd, run, webTasks, webTrials), /Stale task proof/);
    await put(reactComponents, components);
    const repeat = await auditionTasks(input, { feedback: 'Keep gestures' });
    await put(reactPage('queue'), view({ wrong: true }));
    await assert.rejects(replayAssembly(input, repeat), /failed at records/);
    await assert.rejects(verifyAuditions(cwd, run, webTasks, webTrials), /Stale task proof/);
    await put(display.sheets[1].path, 'unrelated');
    await assert.rejects(verifyAuditions(cwd, run, webTasks, webTrials), /Stale task proof/);
  });

test('a syntax failure sends the proposed lines back for repair before judging or publishing',
  { skip: chromiumUnavailable }, async t => {
    const { input, put } = await workspace(t);
    input.run.protocolVersion = 34;
    Object.assign(input.webTasks.tasks[0], { market: 'tob', exploration: 'interaction' });
    await put(paths.webCompositions, input.webTasks);
    let proposals = 0, judged = 0;
    const result = await auditionTasks(input, { callModel(pass, { prompt, parseResponse }) {
      if (pass === 'web-task-judge') {
        judged++;
        assert.equal(proposals, 2);
        assert.doesNotMatch(prompt, /original code|priorScope|runtime\.records/);
        return parseResponse(ballot(['first', 'second'], ['tob']));
      }
      const { modules, priorScope, correction } = JSON.parse(prompt.split('\n\n').at(-1));
      const change = (line, replacement, css) => parseResponse({
        edits: [{ pageIds: ['queue'], from: line, to: line, replacement }], css,
      });
      if (++proposals === 1) return change(3, 'return <main data-af-page="queue"><h1>In place</h2>', 'button{padding:12px}');
      assert.match(correction, /closing|tag/);
      assert.match(priorScope, /padding:12px/);
      const broken = modules[0].lines.find(line => line.includes('In place</h2>'));
      return change(Number(broken.split(' ')[0]), broken.replace(/^\d+ /, '').replace('</h2>', '</h1>'), '');
    } });
    assert.equal(judged, 1);
    assert.equal(result.report.groups[0].failures[0].round, 'alternative-1');
    const sources = result.report.groups[0].candidates.map(({ source }) => JSON.parse(result.files.get(source.path)));
    const repaired = sources.find(item => item.pages[0].jsx.includes('In place</h1>'));
    assert.match(repaired.css, /padding:12px/);
  });

test('after a wrong-record failure both candidates inherit the corrected binding and scoped style',
  { skip: chromiumUnavailable }, async t => {
    const { input, put } = await workspace(t);
    input.run.protocolVersion = 34;
    Object.assign(input.webTasks.tasks[0], { market: 'tob', exploration: 'interaction' });
    await put(paths.webCompositions, input.webTasks);
    await put(reactPage('queue'), view({ wrong: true }));
    let proposals = 0;
    const result = await auditionTasks(input, { callModel(pass, { prompt, parseResponse }) {
      if (pass === 'web-task-judge') return parseResponse(ballot(['first', 'second'], ['tob']));
      const { modules, priorScope, correction } = JSON.parse(prompt.split('\n\n').at(-1));
      const lines = modules[0].lines;
      const change = (line, replacement, css) => parseResponse({
        edits: [{ pageIds: ['queue'], from: line, to: line, replacement }], css,
      });
      if (++proposals === 1) {
        assert.match(correction, /failed at records/);
        const index = lines.findIndex(line => line.includes('runtime.records[i]'));
        return change(index + 1, lines[index].replace(/^\d+ /, '').replace('runtime.records[i]', 'row'), 'button{padding:12px}');
      }
      assert.match(priorScope, /padding:12px/);
      assert.match(lines.join('\n'), /runtime.commit\(row.key/);
      const heading = lines.findIndex(line => line.includes('<h1>Queue'));
      return change(heading + 1, '  return <main data-af-page="queue"><h1>Review together</h1>', 'main{display:grid}');
    } });
    assert.equal(proposals, 2);
    assert.equal(result.report.groups[0].failures[0].round, 'initial');
    for (const { source } of result.report.groups[0].candidates) {
      const candidate = JSON.parse(result.files.get(source.path));
      assert.match(candidate.css, /padding:12px/);
      assert.doesNotMatch(candidate.pages[0].jsx, /runtime\.records\[i\]/);
    }
  });

test('interactive ranking binds professional priorities to replayed candidates and rejects a changed winner',
  { skip: chromiumUnavailable }, async t => {
    const { input, put } = await workspace(t);
    const { cwd, run, webTasks, webTrials } = input;
    run.protocolVersion = 34;
    Object.assign(webTasks.tasks[0], { market: 'tob', exploration: 'interaction' });
    await put(paths.webCompositions, webTasks);
    const callModel = async (pass, { prompt, parseResponse }) => {
      assert.match(prompt, /"modernity":20/);
      if (pass === 'web-task-alternative') {
        const { modules } = JSON.parse(prompt.split('\n\n').at(-1));
        assert.deepEqual(modules.map(m => m.pageId), ['queue']);
        assert.match(modules[0].lines[2], /3 .*<h1>Queue/);
        return parseResponse({ edits: [{ pageIds: ['queue'], from: 3, to: 3,
          replacement: '  return <main data-af-page="queue"><h1>ContactSheet</h1>' }], css: alternative(false).css });
      }
      assert.equal(pass, 'web-task-judge');
      assert.doesNotMatch(prompt, /function Queue|ContactSheet|clarity and continuity >=4/);
      return parseResponse(ballot(['first', 'second'], ['tob'],
        (label, key) => label === 'second' && key === 'innovation' ? 5 : 4));
    };
    const comparison = await auditionTasks(input, { callModel });
    assert.equal(comparison.report.groups[0].winner, 'second');
    await compileStyles(cwd, ['queue']);
    await replayAssembly(input, comparison);
    const capture = { artifacts: [], checkpointPaths: [] };
    run.webTasks = await publishAuditions(input, comparison.report, comparison.files, capture);
    const display = run.webTasks.comparisons[0];
    assert.equal(display.signature, 'second crop marks');
    assert.equal(display.totals.second.score, 4.2);
    const { report } = await verifyAuditions(cwd, run, webTasks, webTrials);
    report.groups[0].decision.winner = report.groups[0].winner = 'first';
    await put(paths.webAuditions, report);
    run.webTasks.auditionDigest = contentDigest(report);
    await assert.rejects(verifyAuditions(cwd, run, webTasks, webTrials), /inconsistent audience ranking/);
  });
