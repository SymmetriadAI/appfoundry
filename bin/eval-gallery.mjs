#!/usr/bin/env node
import { mkdir, readFile, writeFile, rename, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadProjectEnvironment } from '../lib/runtime.mjs';
import { createStore } from '../lib/store.mjs';
import { createController } from '../lib/engine.mjs';
import { galleryRequest } from '../lib/gallery-pilot.mjs';
import { deliveryCoverage, galleryMetrics } from '../lib/gallery-metrics.mjs';
import { createWorker } from '../lib/worker.mjs';
import { executeStage } from '../lib/stages.mjs';
import { safeDiagnostic } from '../lib/codex.mjs';
import { assertBrowserHost } from '../lib/browser-host.mjs';
import { createCheckRunner } from '../lib/check-runner.mjs';
import { verificationEnvironment } from '../lib/stage-checks.mjs';

loadProjectEnvironment();
const { values } = parseArgs({ options: {
  case: { type: 'string' }, 'share-links': { type: 'boolean' }, out: { type: 'string' }, resume: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
  preflight: { type: 'boolean' }, 'repair-note': { type: 'string' },
  model: { type: 'string' }, effort: { type: 'string' }, retry: { type: 'boolean' },
  'playwright-version': { type: 'string' }, 'continue-repair': { type: 'boolean' },
} });
const market = values.case;
const repairNote = safeDiagnostic(values['repair-note']).trim();
if (values['repair-note'] !== undefined && (!values['continue-repair'] || values.retry || values.preflight ||
    values['dry-run'] || !repairNote || repairNote.length > 2000)) {
  throw new Error('--repair-note requires --resume --continue-repair and 1–2000 characters of diagnostic text');
}
if (values.preflight && values.resume) throw new Error('Preflight requires its own temporary directory');
if ((values.retry || values['continue-repair']) && !values.resume) throw new Error('Use --resume --out <trial> to retry');
if (values.resume && !values.out) throw new Error('Supply --out <trial> to resume a recorded run');
const playwright = values['playwright-version'] || process.env.APPFOUNDRY_CHECK_DOCKER_IMAGE?.match(/:v(\d+\.\d+\.\d+)/)?.[1]
  || createRequire(import.meta.url)('playwright/package.json').version;
const request = await galleryRequest(createController(), market, { model: values.model, effort: values.effort, playwright, shareLinks: values['share-links'] });
if (values['dry-run']) {
  const { brief, productMarkdown } = request.spec;
  const report = await createController().assess_requirements({ market, platforms: request.platforms, idea: request.idea, brief, productMarkdown });
  console.log(JSON.stringify({ title: request.title, digest: report.digest, features: report.rows.length, ruleCoverage: report.ruleCoverage, plan: report.modulePlan }, null, 2));
  process.exit(0);
}
await assertBrowserHost();
const root = resolve(values.out ?? 'test-results/gallery-eval');
await mkdir(root, { recursive: true });
const home = values.resume ? root : await mkdtemp(join(root, market + '-'));
const log = join(home, 'result.json');
if (!values.preflight) console.log(log);
const signal = AbortSignal.timeout(3 * 60 * 60 * 1000);
const prior = values.resume && JSON.parse(await readFile(log, 'utf8'));
if (prior && (prior.market !== market || prior.digest !== request.spec.approvedDigest)) throw new Error('Different pilot scope');
const runner = await createCheckRunner({ cwd: home, run: request, env: verificationEnvironment(), signal });
// A present Docker image does not guarantee that the VM shares the worker's directory.
const marker = '.af-probe-' + randomUUID();
try {
  await writeFile(join(home, marker), marker, { flag: 'wx', mode: 0o600 });
  const probe = await runner.execute('node', ['-e', "console.log(require('node:fs').readFileSync(process.argv[1], 'utf8'))", marker],
    { cwd: home, timeout: 30000 });
  if (probe.code || probe.stdout.trim() !== marker) throw new Error('Verification runner cannot read the trial directory.');
} finally {
  await runner.close();
  await rm(join(home, marker), { force: true });
  if (values.preflight) await rmdir(home);
}
if (values.preflight) {
  console.log(JSON.stringify({ market, playwright, runner: runner.kind, image: runner.details?.image, readable: true }));
  process.exit(0);
}
const store = createStore({ home, url: '', key: '' });
const controller = createController(store);
const initial = prior ? await controller.get({ runId: prior.runId }) : await controller.startFromSpec(request);
if (prior && initial.status === 'running' &&
    (await store.read({ runId: initial.id })).runs[initial.id].lease?.expiresAt > Date.now()) {
  throw new Error('A worker is already active for this run.');
}
if (repairNote && initial.status !== 'failed') throw new Error('Repair notes are for failed runs only.');
const runId = initial.id;
const data = prior || { market, runId, title: initial.title, digest: initial.specification.digest, workflow: initial.workflow,
  protocolVersion: initial.protocolVersion, model: initial.models.design, startedAt: initial.createdAt,
  modules: initial.modulePlan.modules.map(m => m.id), features: initial.requirements.rows.length,
  runner: runner.kind, image: runner.details?.image, attempts: [], usage: [], calls: [], retries: 0 };
// The previous report may be from an interrupted worker with an environment failure.
const lastVerify = data.attempts.findLast(a => a.stage === 'verify' && a.passed !== undefined);
if (lastVerify && data.verification?.infrastructure) lastVerify.infrastructure = true;
data.playwright = playwright;
let saving = Promise.resolve();
function save() {
  data.elapsedMs = (data.finishedAt ? Date.parse(data.finishedAt) : Date.now()) - Date.parse(data.startedAt);
  Object.assign(data, galleryMetrics(data));
  const snapshot = JSON.stringify(data, null, 2) + '\n';
  saving = saving.then(async () => {
    await writeFile(log + '.tmp', snapshot, { mode: 0o600 });
    await rename(log + '.tmp', log);
  });
  return saving;
}
async function record(run) {
  Object.assign(data, { status: run.status, stage: run.currentStage, error: run.error, repairs: run.repairCount,
    finishedAt: ['completed', 'failed', 'cancelled'].includes(run.status) ? run.updatedAt : undefined,
    workspace: run.workspace, checkpoint: run.checkpoint, deliveryCommit: run.deliveryCommit });
  if (run.verification) data.verification = run.verification;
  await save();
  if (run.status === 'completed') {
    data.coverage = await deliveryCoverage(run);
    await save();
  }
  console.log(new Date().toISOString(), market, run.status, run.currentStage, run.error ?? '');
}
const worker = createWorker(store, { home, async executeStage(context) {
  const { stage, onEvent } = context;
  const attempt = { stage, start: new Date().toISOString() };
  if (stage === 'debug' && repairNote) attempt.repairNote = repairNote;
  data.attempts.push(attempt);
  data.stage = stage;
  data.status = 'running';
  await save();
  try {
    const result = await executeStage({ ...context, repairNote: attempt.repairNote,
      onModelUsage(event) { data.usage.push({ stage, ...event }); },
      onModelTiming(event) {
        data.calls.push({ stage, ...event });
        // Preserve completed turns of a parallel stage if the worker is interrupted.
        // Propagate any queued write failure at the next awaited save.
        void save().catch(() => {});
      },
      onEvent(event) {
        if (event.type !== 'codex' || !event.message.includes('阶段')) console.log(new Date().toISOString(), market, stage, event.type, safeDiagnostic(event.message).slice(0, 240));
        return onEvent(event);
      },
    });
    if (stage === 'verify') {
      attempt.passed = result.passed;
      attempt.infrastructure = result.result.infrastructure === true;
      attempt.commandsPassed = result.result.commandsPassed;
      attempt.failures = result.result.evidence.filter(e => !e.passed).map(e => e.id);
      attempt.blockers = result.result.review?.findings ?? [];
    }
    return result;
  } catch (error) {
    attempt.error = safeDiagnostic(error.message);
    throw error;
  } finally {
    attempt.end = new Date().toISOString();
    await save();
  }
} });
let current = initial;
if ((values.retry || values['continue-repair']) && current.status === 'failed') {
  current = await controller.retry({ runId, ...(values['continue-repair'] &&
    { continueRepair: true, expectedVerifyAttempt: current.stages.verify.attempt }) });
  data.retries++;
}
await record(current);
while (current.status === 'queued' || current.status === 'running') {
  signal.throwIfAborted();
  if (!await worker.tick(signal)) throw new Error('No available stage. Inspect the lease or another active worker.');
  current = await controller.get({ runId });
  await record(current);
}
if (current.status !== 'completed') process.exitCode = 1;
