// Run from the AppFoundry repository root. Keep the evaluator outside the generated checkout.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { verifyFlightStudy } from '../../../lib/arc-benchmark/flight-study.mjs';
import { createController } from '../../../lib/engine.mjs';
import { createStore } from '../../../lib/store.mjs';
import { createWorker } from '../../../lib/worker.mjs';
import { executeStage } from '../../../lib/stages.mjs';

const [action, trial, detail] = process.argv.slice(2);
const parent = resolve('test-results/arc-runs');
const protocol = JSON.parse(await readFile(new URL('./protocol.json', import.meta.url)));
const study = await verifyFlightStudy();
await mkdir(parent, { recursive: true });
const starting = action === 'start' || action === 'diagnostic';
assert(starting || ['show', 'step', 'answer', 'approve'].includes(action), 'Choose start, diagnostic, show, step, answer or approve.');
const home = starting ? await mkdtemp(join(parent, 'flight-')) : resolve(trial);
assert.equal(dirname(home), parent, 'Use the run directory printed by start');
const lock = join(home, 'flight-protocol.json');
if (starting) {
  await writeFile(lock, JSON.stringify({ track: action === 'start' ? 'blind' : 'diagnostic-v1', hash: study.hash, revision: study.revision,
    cases: study.cases.map(c => c.id), frozenAt: new Date().toISOString() }, null, 2), { flag: 'wx' });
}
const frozen = JSON.parse(await readFile(lock));
assert.equal(frozen.hash, study.hash, 'Protocol has changed');
assert.deepEqual(frozen.cases, study.cases.map(c => c.id), 'Scenario inventory has changed');
const store = createStore({ home, url: '', key: '' });
const controller = createController(store);
if (starting) {
  const params = {
    title: 'Ctrip Travel', idea: protocol.idea, mode: 'new',
    platforms: ['web'], maxRepairs: 0, models: Object.fromEntries(
      ['discovery','design','screens','prototype','contracts','frontend','backend','integration','verify','debug','delivery'].map(stage => [stage, protocol.model])),
  };
  if (action === 'diagnostic') {
    const spec = JSON.parse(await readFile(new URL('./diagnostic-spec.json', import.meta.url)));
    await controller.startFromSpec({ ...params, spec });
  } else await controller.start(params);
}
const { runs } = await controller.list();
assert.equal(runs.length, 1);
const runId = runs[0].id;
const get = () => controller.get({ runId });
const before = await get();
if (action === 'step') {
  assert.equal(before.status, 'queued');
  assert.equal(before.currentStage, detail);
  const worker = createWorker(store, { home, executeStage });
  await worker.tick();
} else if (action === 'answer') {
  const answers = JSON.parse(await readFile(detail, 'utf8'));
  assert.deepEqual(answers.map(a => a.id), before.questions.map(q => q.id));
  await controller.answer({ runId, expectedRound: before.conversation.length, answers });
} else if (action === 'approve') {
  assert(detail && before.requirementsReview?.digest === detail);
  await controller.review_requirements({ runId, expectedDigest: detail, decision: 'approve' });
}
const run = await get();
const { status, currentStage, questions, error, checkpoint, workspace, requirementsReview } = run;
await writeFile(join(home, 'run.json'), JSON.stringify(run, null, 2));
console.log(JSON.stringify({ home, track: frozen.track, runId, status, currentStage, questions, error, checkpoint, workspace,
  approvalDigest: requirementsReview?.digest }, null, 2));
if (status === 'failed') process.exitCode = 1;
