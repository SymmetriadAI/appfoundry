import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { convertArc, verifyCoverage } from '../lib/arc-benchmark/convert.mjs';
import { auditImport } from '../lib/arc-benchmark/audit-import.mjs';
import { createController } from '../lib/engine.mjs';
import { addReviewCases } from '../lib/review-probes.mjs';
import { traceRequirements } from '../lib/requirements.mjs';
import { createStore } from '../lib/store.mjs';
import { createWorker } from '../lib/worker.mjs';
import { resumeGeneration, startGeneration } from '../lib/arc-benchmark/generate.mjs';
import { withPrototypeDraft } from '../lib/arc-benchmark/prototype-draft.mjs';
import { ctripChecks } from '../benchmarks/arc/ctrip/page-checks.mjs';
import { entryCases, entrySchema } from '../lib/domain-scope.mjs';
import { compileJourneys, journeysSchema } from '../lib/web-journeys.mjs';

// A nested requirement tree with a shared picture, cross-reference and
// multi-step scenario. No checkout or browser is required to run this suite.
function authorInput() {
  const home = { id: 'IMG-HOME', reference: 'reference/home.png', page: 'home' };
  const result = { id: 'IMG-DETAIL', reference: 'reference/detail.png', page: 'note_details' };
  const leaf = (id, name, text, image, steps) => ({
    id, name, description: { text, image }, children: [],
    scenarios: [{ id: 'SCN-' + id + '-01', name, steps }],
  });
  const group = (id, name, children) => ({ id, name, children, description: { text: 'Support ' + name }, scenarios: [] });
  const browse = leaf('REQ-1.1', 'List notes', 'Notes are sorted by title.', [home], [{
    id: 'STEP-1', Given: 'A and B exist.', When: 'Open Notes.', Then: 'A precedes B.', references: ['\\ref[image](IMG-HOME)'],
  }]);
  const detail = leaf('REQ-1.2.1', 'Open a note', 'Show the selected note.', [home, result], [{
    id: 'STEP-2', Given: 'The list is open.', When: 'Select B.', Then: 'The title is B.',
    references: ['\\ref[requirement](REQ-1.1)', '\\ref[image](IMG-DETAIL)'],
  }, { id: 'STEP-3', Given: 'B is open.', When: 'Go back.', Then: 'Focus returns to B.' }]);
  const doc = group('ROOT', 'Notebook', [group('REQ-1', 'Find notes', [browse, group('REQ-1.2', 'Details', [detail])])]);
  const images = new Map([home, result].map(item => [item.reference, Buffer.from(item.id)]));
  return { app: 'keep', images, doc };
}

test('author inputs compile deterministically to native v2 and carry each ordered history to acceptance', async t => {
  const input = authorInput();
  const converted = await convertArc(input);
  assert.deepEqual(await convertArc(input), converted);
  const { request, trace } = converted;
  const { brief, approvedDigest, referenceImages } = request.spec;
  assert.equal(brief.version, 2);
  assert.deepEqual(referenceImages.map(i => i.features), [['req-1-1', 'req-1-2-1'], ['req-1-2-1']]);
  assert.deepEqual(trace.nodes.at(-1).pages, ['home', 'note_details']);
  assert.equal(trace.nodes.at(-1).primaryPage.route, '/note-details');
  assert.deepEqual(trace.scenarios[1].steps[0].requirements, ['REQ-1.1']);
  const home = await mkdtemp(join(tmpdir(), 'af-arc-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const controller = createController(createStore({ home, url: '', key: '' }));
  const run = await controller.startFromSpec(request);
  assert.equal(run.workflow, 'relaxed');
  assert.equal(run.currentStage, 'design');
  assert.equal(run.specification.digest, approvedDigest);
  const cases = [];
  addReviewCases(cases, brief.flows, run.specification.probes);
  assert.deepEqual(cases.map(c => c.id), trace.scenarios.map(s => s.acceptance));
  assert.deepEqual(cases[1].steps, ['The list is open.', 'Select B.', 'Verify: The title is B.', 'B is open.', 'Go back.']);
  assert.equal(cases[1].expected, 'Focus returns to B.');
  const report = traceRequirements(brief, run, { cases });
  assert.equal(report.rows.length, 2);
  assert.throws(() => traceRequirements(brief, run, { cases: cases.slice(1) }), /req-1-1/);
});

test('page checks preserve the task and bind a second requirement to a real source page', async () => {
  const input = { ...authorInput(), yamlSha256: 'a'.repeat(64) };
  const checks = { app: input.app, yamlSha256: input.yamlSha256, bindings: [
    { owner: 'REQ-1.1', page: 'home', controls: [
      ['REQ-1.2.1', { state: 'expanded', role: 'button', name: 'Show' }],
    ] },
  ] };
  const baseline = await convertArc(input);
  const result = await convertArc(input, checks);
  const { request, trace } = result;
  const { spec } = request;
  assert.equal(spec.productMarkdown, baseline.request.spec.productMarkdown);
  assert.deepEqual(spec.probes, baseline.request.spec.probes);
  assert.notEqual(spec.approvedDigest, baseline.request.spec.approvedDigest);
  assert.deepEqual(trace.pageChecks, [{ id: 'control-req-1-1-1', owner: 'REQ-1.1',
    source: 'REQ-1.2.1', page: 'home', state: 'expanded' }]);
  const page = spec.brief.flows[0].features[0].page;
  assert.deepEqual(page.states, ['default', 'expanded']);
  await assert.rejects(convertArc(input, { ...checks, app: 'other' }), /reviewed task/);
  await assert.rejects(convertArc({ ...input, yamlSha256: 'b'.repeat(64) }, checks), /YAML revision/);
  const invalid = structuredClone(checks);
  invalid.bindings[0].page = 'profile';
  await assert.rejects(convertArc(input, invalid), /Wrong source page/);
  invalid.bindings[0].controls[0][1].name = 'Unspecified control';
  await assert.rejects(convertArc(input, invalid), /Missing control name/);
  delete page.controls;
  const updated = await createController().assess_requirements({ ...request, ...spec });
  assert(updated.readyForReview);
  spec.approvedDigest = trace.digest = updated.digest;
  assert.throws(() => verifyCoverage(input, result, checks), /REQ-1.1/);
});

test('reviewed page checks compile native journeys and audit their coverage independently', async () => {
  const input = { ...authorInput(), yamlSha256: 'a'.repeat(64) };
  const checks = { app: input.app, yamlSha256: input.yamlSha256, bindings: [
    { owner: 'REQ-1.1', page: 'home', entry: { state: 'default', role: 'button', name: 'Notes', critical: true },
      journeys: [{ id: 'open-note', locale: 'en', steps: [
        { feature: 'req-1-1', action: 'click' }, { feature: 'req-1-2-1', action: 'observe', control: 'title' },
      ] }] },
    { owner: 'REQ-1.2.1', page: 'note-details', controls: [
      ['REQ-1.2.1', { state: 'default', key: 'title', critical: true, role: 'heading', name: 'selected note' }],
    ] },
  ] };
  const result = await convertArc(input, checks);
  assert.equal(result.trace.webCoverage.inJourneys, 2);
  assert.deepEqual(result.trace.webCoverage.journeys[0].controls, result.trace.pageChecks.map(c => c.id));
  assert.deepEqual(result.request.spec.probes, (await convertArc(input)).request.spec.probes);
  result.trace.webCoverage.journeys.pop();
  assert.throws(() => verifyCoverage(input, result, checks));
  checks.bindings[0].journeys[0].steps[1].control = 'missing';
  await assert.rejects(convertArc(input, checks), /unknown Web control/);
});

test('ARC derives only single-page controls and answers gaps from that feature’s public examples', async () => {
  const input = authorInput();
  const [list, group] = input.doc.children[0].children;
  list.description.text = 'Click "Notes" to show the "All notes" heading.';
  group.children[0].description.text = 'Click "Open" to display details.';
  group.children[0].scenarios[0].steps[0].When = 'Click Open on B.';
  const options = { deriveWeb: true };
  const original = await convertArc(input);
  const mapped = await convertArc(input, undefined, options);
  assert.deepEqual(mapped.request.spec.probes, original.request.spec.probes);
  assert.equal(mapped.request.spec.productMarkdown, original.request.spec.productMarkdown);
  assert.notEqual(mapped.trace.digest, original.trace.digest);
  const { derived, clarifications } = mapped.trace.webMapping;
  assert.deepEqual(derived.map(c => c.control.name), ['Notes', 'All notes']);
  assert(derived.every(c => c.feature === 'req-1-1' && c.source.startsWith('prd-') && c.journey));
  assert.equal(clarifications.length, 1);
  assert.equal(clarifications[0].key, 'web-trigger');
  assert.deepEqual(clarifications[0].sources, [mapped.trace.scenarios[1].source]);
  const replay = () => verifyCoverage(input, mapped, undefined, options);
  assert.equal(replay().cases, 2);
  clarifications[0].sources[0] = mapped.trace.scenarios[0].source;
  assert.throws(replay, /Web mapping/);
  group.children[0].scenarios[0].steps[0].When = 'TBD';
  await assert.rejects(convertArc(input, undefined, options), /web-trigger/);
});

test('Ctrip binds each reviewed control to a journey, including the six booking fields', () => {
  const rows = ctripChecks.bindings.map(({ owner, page, entry, controls = [], journeys }) => ({
    id: owner.toLowerCase().replaceAll('.', '-'), actor: 'traveler', platform: 'web', flowId: owner.split('.')[0],
    page: { id: page, route: page === 'home' ? '/' : '/' + page, states: ['default'],
      entry: entry && entrySchema.parse(entry), controls: controls.map(([, c]) => entrySchema.parse(c)),
      journeys: journeys && journeysSchema.parse(journeys) },
  }));
  const compile = () => compileJourneys(rows, entryCases(rows), { protocolVersion: 24 });
  const { webJourneys, webCoverage } = compile();
  assert.deepEqual([webCoverage.withControls, webCoverage.controls, webCoverage.inJourneys], [19, 34, 34]);
  assert.equal(webJourneys.length, 13);
  assert.equal(webJourneys.filter(j => j.preview).length, 4);
  const booking = webJourneys.find(j => j.id === 'book-economy');
  assert.deepEqual(booking.flowIds, ['REQ-2', 'REQ-3']);
  assert.deepEqual(booking.steps.at(-2).target.transfer.carry.map(f => f.key),
    ['flight', 'origin', 'destination', 'date', 'cabin', 'fare']);
  const owner = rows.find(row => row.id === booking.owner);
  const path = owner.page.journeys.find(j => j.id === booking.id);
  path.steps.at(-2).parameters = {};
  assert.throws(compile, /unbound or unused record/);
  path.steps.at(-2).parameters = { flight: 'JD5162' };
  path.steps.pop();
  assert.throws(compile, /transfer destination/);
});

test('audit detects a re-approved omission independently of the digest', async t => {
  const home = await mkdtemp(join(tmpdir(), 'af-audit-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { summary } = await auditImport(authorInput(), home);
  assert.equal(summary.detectedOmission, 'SCN-REQ-1.2.1-01');
  assert.equal(summary.probes, 2);
  assert.equal(summary.steps, 3);
  assert.equal(summary.pages, 2);
  assert.equal(summary.requirementRefs, 1);
  assert.equal(summary.imageRefs, 2);
});

test('a failed visual review keeps just editable sources bound to the same run and reruns the stage', async t => {
  const home = await mkdtemp(join(tmpdir(), 'arc-draft-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const run = { id: 'example', mode: 'new', platforms: ['web'], protocolVersion: 22,
    specification: { digest: 'approved' }, checkpoint: 'screens' };
  async function tree() {
    const cwd = await mkdtemp(join(home, 'tree-'));
    await mkdir(join(cwd, '.appfoundry'));
    await writeFile(join(cwd, '.appfoundry/pages.json'), JSON.stringify({ pages: [{ id: 'home', platform: 'web' }] }));
    return { cwd, stage: 'prototype', run };
  }
  const first = await tree();
  const failure = new Error('Prototype readability checks failed: clipped heading');
  await assert.rejects(withPrototypeDraft(home, first, async ({ cwd }) => {
    const dir = join(cwd, '.appfoundry/prototype');
    await mkdir(dir);
    await writeFile(join(dir, 'home.jsx'), 'export default function Home() {return <h1>News</h1>}');
    await writeFile(join(dir, '_styles.css'), 'h1 { color: navy }');
    await writeFile(join(dir, 'images.json'), '{}');
    throw failure;
  }), error => error === failure);
  const retry = await tree();
  const file = join(home, 'prototype-draft.json');
  const draft = JSON.parse(await readFile(file));
  assert.equal(Object.keys(draft.files).length, 2);
  for (const key of [{ checkpoint: 'later' }, { id: 'different' }, { specification: { digest: 'changed' } }]) {
    await assert.rejects(withPrototypeDraft(home, { ...retry, run: { ...run, ...key } }, assert.fail), /another run/);
  }
  const result = await withPrototypeDraft(home, retry, async ({ cwd, prototypeDraft }) => {
    assert.match(prototypeDraft, /clipped heading/);
    const dir = join(cwd, '.appfoundry/prototype');
    assert.match(await readFile(join(dir, 'home.jsx'), 'utf8'), /News/);
    await assert.rejects(readFile(join(dir, 'images.json')), { code: 'ENOENT' });
    return 'reviewed again';
  });
  assert.equal(result, 'reviewed again');
  draft.files['.appfoundry/visual-review.json'] = '{}';
  await writeFile(file, JSON.stringify(draft));
  await assert.rejects(withPrototypeDraft(home, await tree(), assert.fail), /Unexpected prototype draft files/);
});

test('resume checks the exported approval and recovers the same run after a failed handoff', async t => {
  const root = await mkdtemp(join(tmpdir(), 'arc-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = 'keep-123abc', home = join(root, name);
  const { request } = await convertArc(authorInput());
  const exportPath = join(home, 'spec/request.json');
  await mkdir(join(home, 'spec'), { recursive: true });
  await writeFile(exportPath, JSON.stringify(request));
  const { started } = await startGeneration({ home, request });
  const previous = await resumeGeneration(name, { root });
  assert.equal(previous.runId, started.id);
  await assert.rejects(resumeGeneration('../' + name, { root }), /directory name/);
  await assert.rejects(resumeGeneration(name, { root, retry: true }), /failed stage/);
  const changed = structuredClone(request);
  changed.spec.probes.pop();
  await writeFile(exportPath, JSON.stringify(changed));
  await assert.rejects(resumeGeneration(name, { root }), /approved request/);
  await writeFile(exportPath, JSON.stringify(request));

  // A missing worker reference root fails before model invocation. The CLI
  // snapshot is still queued, so recovery has to consult the store.
  const store = createStore({ home, url: '', key: '' });
  const worker = createWorker(store, { home });
  await worker.tick();
  await assert.rejects(resumeGeneration(name, { root }), /Cannot resume failed/);
  const resumed = await startGeneration(await resumeGeneration(name, { root, retry: true }));
  assert.equal(resumed.started.id, started.id);
  assert.equal(resumed.started.status, 'queued');
  const history = (await readFile(join(home, 'metrics.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(history.map(event => event.type), ['start', 'checkpoint', 'resume', 'checkpoint']);
  await createController(store).cancel({ runId: started.id });
  await assert.rejects(resumeGeneration(name, { root }), /cancelled/);
});

test('an internally valid smaller import cannot satisfy the original inventory', async () => {
  const original = authorInput();
  const reduced = authorInput();
  reduced.doc.children[0].children.pop();
  reduced.images.delete('reference/detail.png');
  const candidate = await convertArc(reduced);
  assert.throws(() => verifyCoverage(original, candidate));
  const complete = await convertArc(original);
  for (const [change, pattern] of [
    [r => { r.request.spec.probes.pop(); r.trace.scenarios.pop(); }, /SCN-REQ-1.2.1-01/],
    [r => { r.request.spec.probes[1].steps.reverse(); }, /STEP-2/],
    [r => { r.request.spec.probes[1].expected = 'Return to A.'; }, /SCN-REQ-1.2.1-01/],
    [r => { r.trace.scenarios[1].steps[0].images = []; }, /STEP-2/],
    [r => { r.trace.nodes.at(-1).pages = ['home']; }, /REQ-1.2.1/],
    [r => { r.request.spec.productMarkdown = r.request.spec.productMarkdown.replace('\\ref[requirement]', 'lost'); }, /STEP-2/],
  ]) {
    const altered = structuredClone(complete);
    change(altered);
    assert.throws(() => verifyCoverage(original, altered), pattern);
  }
});

test('imports fail closed on dangling cross-references, changed image identities or invalid step IDs', async () => {
  for (const change of [
    input => input.images.delete('reference/home.png'),
    input => { input.doc.children[0].children[0].scenarios[0].steps[0].id = 'STEP-3'; },
    input => { input.doc.children[0].children[0].scenarios[0].steps[0].references = ['\\ref[requirement](REQ-9)']; },
    input => { input.doc.children[0].children[0].description.image = [{ id: 'IMG-HOME', reference: 'reference/detail.png', page: 'home' }]; },
  ]) {
    const input = authorInput();
    change(input);
    await assert.rejects(convertArc(input));
  }
});
