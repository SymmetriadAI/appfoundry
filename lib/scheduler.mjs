import { randomUUID } from 'node:crypto';
import { DEFAULT_MODEL, STAGE_GRAPH, STAGES } from './catalog.mjs';
import {
  canDeliver, prototypeBudget, requiresDirectionReview, requiresPrototypeReview, verificationDecision, waitingForScope,
} from './acceptance-policy.mjs';
import { safeDiagnostic } from './codex.mjs';

export const LEASE_MS = 45_000;
const MAX_EVENTS = 250;
const NAMES = Object.fromEntries(STAGES.map(({ id, label }) => [id, label]));
const { stage: repair, next: recheck } = STAGE_GRAPH.onVerificationFailure;
const nodes = run => (run.stageGraph ?? STAGE_GRAPH).stages;
export function mergeSources(run) {
  const sources = nodes(run).find(stage => stage.id === 'integration').requires;
  return sources.length > 1 ? sources : [];
}

export function record(run, type, message, stage, now = new Date().toISOString()) {
  run.events.push({ id: randomUUID(), at: now, type, message: String(message).slice(0, 2400), ...(stage && { stage }) });
  if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
  run.updatedAt = now;
}

// Scheduling updates run inside a single store transaction. In particular,
// never retain a mutable reference from the graph in persisted run state.
function selectWave(run, next) {
  run.next = [...next];
  run.currentStage = next[0];
}

export function enqueue(run, next) {
  selectWave(run, next);
  run.status = 'queued';
  run.error = null;
}

export function advance(run, stage = run.next[0]) {
  // A confirmed chat spec is materialized after its successor is enqueued.
  const done = id => id === stage || run.stages[id].status === 'succeeded';
  const ready = nodes(run).filter(node => node.requires.includes(stage) && node.requires.every(done));
  if (!ready.length) throw new Error('No runnable successor for ' + stage);
  enqueue(run, ready.map(node => node.id));
}

export function retryStages(run, extendRepair) {
  if (extendRepair) {
    run.maxRepairs = run.repairCount + 1;
    run.stages[repair].status = 'pending';
    enqueue(run, [repair]);
    return;
  }
  for (const id of run.next) {
    if (run.stages[id].status === 'failed') run.stages[id].status = 'pending';
  }
  run.status = 'queued';
  run.error = null;
}

export function interruptStages(run) {
  for (const id of run.next) {
    if (run.stages[id].status === 'running') run.stages[id].status = 'pending';
  }
  run.status = 'queued';
}

export function beginStages(run) {
  // A reserved checkout must resume that exact commit. A fresh delivery
  // requires a passing report from the latest verification attempt.
  if (!run.pendingDelivery && run.next.includes('delivery') && !canDeliver(run)) {
    run.stages[recheck].status = 'pending';
    selectWave(run, [recheck]);
    record(run, 'recheck', '验收记录缺失或已过期，交付前重新验收。', recheck);
  }
  for (const id of run.next) {
    const stage = run.stages[id];
    if (stage.status === 'succeeded' || run.next.length > 1 && stage.status === 'failed') continue;
    Object.assign(stage, {
      status: 'running', attempt: stage.attempt + 1, startedAt: new Date().toISOString(),
      finishedAt: null, summary: null, model: run.models[id] ?? DEFAULT_MODEL,
    });
    const name = NAMES[id];
    record(run, 'stage-start', `${name} · ${stage.model.model} / ${stage.model.effort}`, id);
  }
}

export function failStage(run, id, error, parallel = false) {
  const message = safeDiagnostic(error?.message ?? error).slice(0, 2400);
  Object.assign(run.stages[id], { status: 'failed', summary: message, finishedAt: new Date().toISOString() });
  record(run, 'stage-error', message, id);
  if (!parallel) Object.assign(run, { status: 'failed', currentStage: id, error: message });
}

export function finishParallel(run) {
  const failed = run.next.find(id => run.stages[id].status === 'failed');
  if (failed) {
    Object.assign(run, { status: 'failed', currentStage: failed, error: run.stages[failed].summary });
    return;
  }
  if (run.next.some(id => run.stages[id].status !== 'succeeded')) throw new Error('并行阶段尚未完成。');
  advance(run);
}

function saveDiscovery(run, result, commit, waiting) {
  if (result.requirementsDraft) {
    run.requirementsDraft = result.requirementsDraft;
    if (result.modulePlan) run.modulePlan = result.modulePlan;
  } else if (!waiting) {
    delete run.requirementsDraft;
    delete run.approvedProduct;
    if (result.materialized) Object.assign(run.specification, { materialized: result.materialized, commit });
  }
  if (result.requirementsReview) run.requirementsReview = result.requirementsReview;
}

function finishVerification(run, result, finishedAt) {
  const { report, previousReview, action } = verificationDecision(run, result, finishedAt);
  if (previousReview) run.previousReview = previousReview;
  else delete run.previousReview;
  run.verification = report;
  if (action === 'pass') {
    if (run.stages[repair].status === 'pending') run.stages[repair].status = 'skipped';
    return advance(run);
  }
  if (action === 'stop') return failStage(run, recheck, new Error(result.summary));
  run.stages[recheck].status = 'failed';
  run.stages[repair].status = 'pending';
  enqueue(run, [repair]);
  record(run, 'repair', '验证失败，安排第 ' + (run.repairCount + 1) + ' 次修复。', repair);
}

export function finishStage(run, id, outcome) {
  const parallel = run.next.length > 1;
  if (outcome.status === 'rejected') return failStage(run, id, outcome.reason, parallel);
  const { result, commit } = outcome.value;
  const prototypeGate = requiresPrototypeReview(run, id, result);
  const directionGate = requiresDirectionReview(run, id, result);
  const waiting = waitingForScope(id, result) || prototypeGate || directionGate;
  const status = waiting ? 'waiting' : 'succeeded';
  const finishedAt = new Date().toISOString();
  Object.assign(run.stages[id], { status, summary: result.summary.slice(0, 2400), finishedAt });
  if (id !== recheck || result.passed) {
    record(run, directionGate ? 'direction-ready' : prototypeGate ? 'prototype-ready' : waiting ? 'questions' : 'stage-complete', result.summary, id);
  }
  if (parallel) {
    (run.parallelCommits ??= {})[id] = commit;
    const running = run.next.find(stage => run.stages[stage].status === 'running');
    if (running) run.currentStage = running;
    return;
  }

  run.checkpoint = commit;
  if (result.requirements) run.requirements = result.requirements;
  if (['design', 'screens'].includes(id) && result.webTasks) run.webTasks = result.webTasks;
  if (id === 'prototype' && result.auditions) {
    run.webTasks = { ...run.webTasks, ...result.auditions, prototypeAttempt: run.stages[id].attempt };
  }
  if (id === 'debug' && result.webRepair) run.webTasks = { ...run.webTasks, repair: result.webRepair };
  if (id === 'discovery') saveDiscovery(run, result, commit, waiting);
  if (id === 'contracts' && result.result?.planDigest) run.planDigest = result.result.planDigest;
  if (id === 'contracts' && result.stageGraph) {
    run.stageGraph = result.stageGraph;
    if (!nodes(run).some(node => node.id === 'backend')) {
      Object.assign(run.stages.backend, { status: 'skipped', summary: '本项目没有单独的后端实现范围。' });
    }
  }
  if (waiting) {
    if (directionGate) {
      run.directionReview = { ...result.directionOptions, attempt: run.stages.design.attempt,
        selectionDigest: run.webTasks.selectionDigest };
    } else if (prototypeGate) {
      run.prototypeReview = { attempt: run.stages.prototype.attempt, ...prototypeBudget(run),
        revisionUsed: run.prototypeReview?.revisionUsed ?? false };
    } else run.questions = result.questions;
    run.status = 'waiting';
    return;
  }
  if (id === recheck) return finishVerification(run, result, finishedAt);
  if (id === repair) {
    run.repairCount++;
    return enqueue(run, [recheck]);
  }
  if (id === 'delivery') {
    run.status = 'completed';
    run.deliveryCommit = commit;
    delete run.pendingDelivery;
    run.error = null;
    record(run, 'completed', '交付提交已就绪。', id);
    return;
  }
  advance(run);
}
