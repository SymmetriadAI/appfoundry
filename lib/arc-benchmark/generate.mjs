import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { readAuthorInputs } from './catalog.mjs';
import { convertArc } from './convert.mjs';
import { createController } from '../engine.mjs';
import { createWorker } from '../worker.mjs';
import { createStore } from '../store.mjs';
import { executeStage } from '../stages.mjs';
import { checkRailInput, railRequest } from './rail.mjs';
import { generationLog } from './generation-log.mjs';
import { withPrototypeDraft } from '../prototype-draft.mjs';
import { approvalDigest } from '../assurance.mjs';
import { readJSON, within } from '../stage-files.mjs';

const json = (dir, file, data) => writeFile(join(dir, file), JSON.stringify(data, null, 2) + '\n');

export async function prepareArc(app, checks, options) {
  assert(!checks || app !== 'rail', 'The rail subset has no page checks.');
  const input = await readAuthorInputs(app === 'rail' ? '12306' : app);
  // The historical two-section text study remains opt-in, separate from full 12306.
  const { request, trace } = app === 'rail' ? { request: railRequest(input.doc) } : await convertArc(input, checks, options);
  if (!trace) checkRailInput(input.doc, request);
  const root = resolve('test-results/arc-runs');
  await mkdir(root, { recursive: true });
  const home = await mkdtemp(join(root, app + '-'));
  const folder = join(home, 'spec');
  const referenceRoot = join(folder, 'reference');
  await mkdir(referenceRoot, { recursive: true });
  const { productMarkdown, brief, referenceImages = [], probes = [], approvedDigest } = request.spec;
  if (trace) {
    await json(folder, 'traceability.json', trace);
    for (const { name } of referenceImages) await writeFile(join(referenceRoot, name), input.images.get('reference/' + name));
  }
  await json(folder, 'request.json', request);
  await json(folder, 'brief.json', brief);
  await writeFile(join(folder, 'PRODUCT.md'), productMarkdown);
  console.log({ app, folder, digest: approvedDigest, flows: brief.flows.length,
    features: brief.assurance.rules.length, probes: probes.length, images: referenceImages.length,
    pageChecks: trace?.pageChecks?.length ?? 0, derived: trace?.webMapping?.derived.length ?? 0,
    clarifications: trace?.webMapping?.clarifications.length ?? 0, journeys: trace?.webCoverage?.journeys.length ?? 0 });
  return { home, request, referenceRoot };
}

// Use the worker's durable state. The CLI snapshot can be a stage behind if
// the previous process stopped between the database commit and the file write.
export async function resumeGeneration(name, { retry = false, root = resolve('test-results/arc-runs') } = {}) {
  assert(/^[a-z0-9]+-[a-zA-Z0-9]{6}$/.test(name), 'Pass a run directory name under test-results/arc-runs.');
  const home = await within(root, name, { directory: true });
  await within(home, 'state.sqlite', { maxBytes: Infinity });
  const { runId, digest } = await readJSON(home, 'generation.json');
  const request = await readJSON(home, 'spec/request.json');
  assert(digest && request.spec.approvedDigest === digest && approvalDigest(request.spec, request) === digest,
    'The exported specification differs from the approved request.');
  const store = createStore({ home, url: '', key: '' });
  const state = await store.read();
  assert.deepEqual(Object.keys(state.runs), [runId], 'Expected an isolated single-run store.');
  const run = state.runs[runId];
  assert.equal(run.specification.digest, digest, 'Stored run belongs to another specification.');
  assert(!run.workspace || await realpath(run.workspace) === join(home, 'projects', runId), 'Unexpected project directory.');
  assert(run.status !== 'running' || run.lease?.expiresAt <= Date.now(), 'The worker still owns this run.');
  if (retry) assert.equal(run.status, 'failed', 'Retry requires a failed stage.');
  else assert(['queued', 'running', 'completed'].includes(run.status), 'Cannot resume ' + run.status + ' without resolving its cause.');
  return { home, referenceRoot: join(home, 'spec/reference'), runId, retry };
}

// No task data, test harness or stage-specific implementation below this point.
export async function startGeneration({ home, request, referenceRoot, runId: existing, retry, openHostServices }) {
  home = await realpath(home);
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const started = existing ? await controller[retry ? 'retry' : 'get']({ runId: existing }) : await controller.startFromSpec(request);
  const runId = started.id;
  const metrics = generationLog(home, started, Boolean(existing));
  // Older benchmarks used a single draft beside their metrics.
  const resume = ctx => ctx.run.protocolVersion >= 34 ? executeStage(ctx) : withPrototypeDraft(home, ctx, executeStage);
  const worker = createWorker(store, { home, referenceRoot, executeStage: ctx => resume({
    ...metrics.observe(ctx), retryRouting: true, openHostServices, onEvent: event => {
      if (event.type !== 'log') console.log(event.type, event.message?.slice(0, 180));
      return ctx.onEvent(event);
    },
  }) });
  async function checkpoint(run) {
    const { status, currentStage, workspace, checkpoint, error, deliveryCommit, protocolVersion, specification } = run;
    const record = { runId, protocolVersion, digest: specification.digest, status, currentStage, workspace, checkpoint, error, deliveryCommit };
    const pending = 'generation-' + process.pid + '.tmp';
    await json(home, pending, record);
    await rename(join(home, pending), join(home, 'generation.json'));
    metrics.checkpoint(run);
    console.log(record);
    return run;
  }
  await checkpoint(started);
  return { started, async advance() {
    assert(await worker.tick(), 'The worker did not acquire the queued run');
    return checkpoint(await controller.get({ runId }));
  } };
}

export async function generate(prepared) {
  const { started, advance } = await startGeneration(prepared);
  let run = started;
  while (run.status === 'queued' || run.status === 'running') run = await advance();
  return run.status === 'completed' && Boolean(run.deliveryCommit);
}
