import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import { extname, isAbsolute, resolve } from 'node:path';
import { DEFAULT_MODEL, STAGES, STAGE_GRAPH, stageGroups } from './catalog.mjs';
import { materializeBrief } from './confirmed-spec.mjs';
import { LEASE_MS, record } from './engine.mjs';
import { paths, readJSON, replaceWorkerOutput, within, work } from './stage-files.mjs';
import { MAX_ARTIFACT_BYTES } from './store.mjs';
import {
  checkpointStage, createStageTree, createWorkspace, deliverWorkspace, deliveryIsCheckedOut,
  inside, mergeParallel, requireCleanDeliveryWorkspace,
} from './workspace.mjs';

const PIPELINE = stageGroups();
const CONFIRMED_ARTIFACTS = [
  { path: paths.product, label: '产品规格' },
  { path: paths.brief, label: '结构化用户流程' },
];
const MIMES = new Map([
  ['.md', 'text/markdown'], ['.json', 'application/json'], ['.txt', 'text/plain'],
  ['.yaml', 'text/yaml'], ['.yml', 'text/yaml'], ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'],
  ['.pdf', 'application/pdf'], ['.log', 'text/plain'],
]);
const NAMES = Object.fromEntries(STAGES.map(({ id, label }) => [id, label]));
const expired = lease => !lease || lease.expiresAt <= Date.now();

function abortIfLost(current, token, signal) {
  if (!current || current.lease?.token !== token || current.status !== 'running') {
    signal.abort(new Error('运行已取消或执行租约已失效。'));
    signal.signal.throwIfAborted();
  }
}

function candidate(state, workerId) {
  return Object.values(state.runs)
    .filter(run => ['queued', 'running'].includes(run.status) && expired(run.lease) &&
      (!run.workerId || run.workerId === workerId))
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
}

async function closeWorktree(tree) {
  try {
    await tree.close();
  } catch (error) {
    process.stderr.write(`[appfoundry] 工作树清理失败：${error.message}\n`);
  }
}

function beginStages(run) {
  for (const id of run.next) {
    const stage = run.stages[id];
    if (stage.status === 'succeeded') continue;
    Object.assign(stage, {
      status: 'running', attempt: stage.attempt + 1, startedAt: new Date().toISOString(),
      finishedAt: null, summary: null, model: run.models[id] ?? DEFAULT_MODEL,
    });
    record(run, 'stage-start', `${NAMES[id]} · ${stage.model.model} / ${stage.model.effort}`, id);
  }
}

export function createWorker(store, { home, executeStage, importRoots = '', workerId = null }) {
  workerId ??= createHash('sha256').update(`${hostname()}\0${home}`).digest('hex').slice(0, 24);
  let lastHeartbeat = 0;
  let active = false;

  async function uploadArtifacts(tree, run, stage, artifacts, report = () => {}) {
    const published = [];
    for (const entry of artifacts ?? []) {
      if (!entry || typeof entry.path !== 'string' || isAbsolute(entry.path) ||
        entry.path.split(/[\\/]/).some(part => ['..', '.git'].includes(part))) {
        throw new Error('阶段产物路径不在项目内。');
      }
      const path = resolve(tree, entry.path);
      const mime = MIMES.get(extname(path).toLowerCase());
      if (!mime) throw new Error(`不支持的产物类型：${entry.path}`);
      const info = await lstat(path);
      if (!info.isFile() || !inside(await realpath(tree), await realpath(path))) {
        throw new Error(`产物必须是工作树内的普通文件：${entry.path}`);
      }
      if (info.size > MAX_ARTIFACT_BYTES) {
        await report({ type: 'artifact-limit', message: `产物超过控制台预览上限，已留在项目目录：${entry.path}` });
        continue;
      }
      const id = randomUUID();
      await store.putArtifact(run.id, id, await readFile(path), mime);
      published.push({
        id, stage, path: entry.path, label: String(entry.label ?? entry.path).slice(0, 180),
        kind: mime.startsWith('image/') ? 'image' : String(entry.kind ?? 'document').slice(0, 40),
        createdAt: new Date().toISOString(),
      });
    }
    return published;
  }

  async function prepareConfirmedSpecification(run, token, abort) {
    const tree = await createStageTree(home, run, 'confirmed-spec', run.checkpoint);
    try {
      abort.signal.throwIfAborted();
      const spec = run.pendingSpec;
      await mkdir(resolve(tree.path, work), { recursive: true });
      await within(tree.path, work, { directory: true });
      const existing = await lstat(resolve(tree.path, paths.brief)).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      const baseBrief = run.mode === 'incremental' && existing ? await readJSON(tree.path, paths.brief) : null;
      const brief = materializeBrief(spec.brief, baseBrief, run);
      await replaceWorkerOutput(tree.path, paths.product, spec.productMarkdown);
      await replaceWorkerOutput(tree.path, paths.brief, JSON.stringify(brief, null, 2) + '\n');
      abort.signal.throwIfAborted();
      const commit = await checkpointStage(tree.path, 'confirmed-spec', CONFIRMED_ARTIFACTS.map(({ path }) => path));
      const artifacts = await uploadArtifacts(tree.path, run, 'discovery', CONFIRMED_ARTIFACTS);
      abort.signal.throwIfAborted();
      return await store.transact(state => {
        const fresh = state.runs[run.id];
        abortIfLost(fresh, token, abort);
        fresh.checkpoint = commit;
        fresh.specification.commit = commit;
        fresh.artifacts.push(...artifacts);
        delete fresh.pendingSpec;
        record(fresh, 'spec-saved', `已保存确认规格的 Git 检查点 ${commit.slice(0, 10)}。`, 'discovery');
        beginStages(fresh);
        return fresh;
      });
    } finally {
      await closeWorktree(tree);
    }
  }

  async function executeUnit(run, stage, token, abort) {
    const tree = await createStageTree(home, run, stage, run.checkpoint);
    let eventQueue = Promise.resolve();
    let eventCount = 0;
    function report(event) {
      if (++eventCount > 40 || abort.signal.aborted || !event?.message) return eventQueue;
      eventQueue = eventQueue.then(() => store.transact(state => {
        const fresh = state.runs[run.id];
        abortIfLost(fresh, token, abort);
        record(fresh, String(event.type ?? 'stage-log').slice(0, 80), event.message, stage);
      })).catch(error => {
        if (!abort.signal.aborted) abort.abort(error);
      });
      return eventQueue;
    }
    try {
      abort.signal.throwIfAborted();
      const conflicts = stage === 'integration'
        ? await mergeParallel(tree.path, ['frontend', 'backend'].map(id => run.parallelCommits[id]))
        : [];
      if (conflicts.length) {
        await report({ type: 'merge', message: `联调需要解决冲突文件：${conflicts.join('、')}` });
      }
      const result = await executeStage({
        stage, cwd: tree.path, run, model: run.stages[stage].model, conflicts,
        signal: abort.signal, onEvent: report,
      });
      await eventQueue;
      abort.signal.throwIfAborted();
      if (!result || typeof result.summary !== 'string' || (stage === 'verify' && typeof result.passed !== 'boolean')) {
        throw new Error('阶段未返回有效的执行结果。');
      }
      const waiting = stage === 'discovery' && result.questions?.length;
      const protocolArtifacts = (result.artifacts ?? []).map(entry => entry.path)
        .filter(path => typeof path === 'string' && path.startsWith(work + '/'));
      const commit = waiting ? run.checkpoint : await checkpointStage(tree.path, stage, [
        ...protocolArtifacts, ...(result.checkpointPaths ?? []),
      ]);
      const artifacts = waiting ? [] : await uploadArtifacts(tree.path, run, stage, result.artifacts, report);
      abort.signal.throwIfAborted();
      return { stage, result, commit, artifacts };
    } finally {
      await eventQueue;
      await closeWorktree(tree);
    }
  }

  async function executeDelivery(run, token, abort) {
    let delivery = run.pendingDelivery;
    if (!delivery) {
      const { commit, artifacts, result } = await executeUnit(run, 'delivery', token, abort);
      await requireCleanDeliveryWorkspace(run.workspace);
      delivery = { commit, artifacts, summary: result.summary.slice(0, 2400) };
      await store.transact(state => {
        const current = state.runs[run.id];
        abort.signal.throwIfAborted();
        abortIfLost(current, token, abort);
        current.pendingDelivery = delivery;
        record(current, 'delivery-start', '正在写入交付分支。', 'delivery');
      });
    }
    try {
      await deliverWorkspace(run, delivery.commit);
    } catch (error) {
      // On the first attempt we own the only publisher. A confirmed checkout failure
      // can release the reservation. After takeover another worker may still be unwinding.
      if (!run.pendingDelivery && !await deliveryIsCheckedOut(run, delivery.commit)) {
        await store.transact(state => {
          const current = state.runs[run.id];
          abortIfLost(current, token, abort);
          delete current.pendingDelivery;
        });
      }
      throw error;
    }
    return { stage: 'delivery', result: { summary: delivery.summary }, commit: delivery.commit, artifacts: delivery.artifacts };
  }

  async function tick(signal) {
    if (active || signal?.aborted) return false;
    active = true;
    let claim;
    try {
      let snapshot = await store.read();
      if (Date.now() - lastHeartbeat > 10_000) {
        lastHeartbeat = Date.now();
        await store.transact(state => {
          (state.workers ??= {})[workerId] = new Date().toISOString();
          for (const [id, at] of Object.entries(state.workers)) {
            if (Date.now() - Date.parse(at) <= 24 * 3600_000) continue;
            const stillAssigned = Object.values(state.runs).some(run =>
              run.workerId === id && !['completed', 'cancelled'].includes(run.status));
            if (!stillAssigned) delete state.workers[id];
          }
        });
        snapshot = await store.read();
      }
      if (!candidate(snapshot, workerId)) return false;
      const token = randomUUID();
      claim = await store.transact(state => {
        const run = candidate(state, workerId);
        if (!run) return null;
        if (run.status === 'running') record(run, 'resumed', '工作器恢复，重新执行未完成的阶段。', run.currentStage);
        run.status = 'running';
        run.workerId = workerId;
        run.lease = { token, expiresAt: Date.now() + LEASE_MS };
        if (!run.pendingSpec) beginStages(run);
        return run;
      });
      if (!claim) return false;
      const abort = new AbortController();
      const stop = () => abort.abort(signal?.reason);
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      const lease = setInterval(() => {
        store.transact(state => {
          const run = state.runs[claim.id];
          abortIfLost(run, token, abort);
          run.lease.expiresAt = Date.now() + LEASE_MS;
          (state.workers ??= {})[workerId] = new Date().toISOString();
        }).catch(error => { if (!abort.signal.aborted) abort.abort(error); });
      }, 5000);
      lease.unref();
      try {
        if (!claim.workspace) {
          const workspace = await createWorkspace(home, importRoots, claim);
          claim = await store.transact(state => {
            const run = state.runs[claim.id];
            abortIfLost(run, token, abort);
            Object.assign(run, workspace);
            return run;
          });
        }
        if (claim.pendingSpec) claim = await prepareConfirmedSpecification(claim, token, abort);
        const pending = claim.next.filter(id => claim.stages[id].status !== 'succeeded');
        const parallel = claim.next.length === 2;
        const results = await Promise.allSettled(pending.map(async id => {
          let outcome;
          try {
            const value = id === 'delivery' ? await executeDelivery(claim, token, abort)
              : await executeUnit(claim, id, token, abort);
            outcome = { status: 'fulfilled', value };
          } catch (reason) {
            outcome = { status: 'rejected', reason };
          }
          if (parallel) {
            await store.transact(state => {
              const run = state.runs[claim.id];
              if (run.lease?.token !== token || run.status !== 'running' || signal?.aborted) return;
              applyParallelResult(run, id, outcome);
            });
          }
          return outcome;
        }));
        await store.transact(state => {
          const run = state.runs[claim.id];
          if (run.lease?.token !== token || run.status !== 'running') return;
          delete run.lease;
          if (signal?.aborted) {
            run.status = 'queued';
            for (const id of pending) {
              if (run.stages[id].status === 'running') run.stages[id].status = 'pending';
            }
            record(run, 'resumed', '工作器已关闭，阶段等待下次启动。');
            return;
          }
          const transportFailure = results.find(outcome => outcome.status === 'rejected');
          if (transportFailure) {
            markFailed(run, pending.find(id => run.stages[id].status === 'running') ?? run.currentStage,
              transportFailure.reason);
          } else if (parallel) {
            const failed = run.next.find(id => run.stages[id].status === 'failed');
            if (failed) {
              run.status = 'failed';
              run.currentStage = failed;
              run.error = run.stages[failed].summary;
            } else {
              advance(run);
            }
          } else {
            applyResults(run, pending, results.map(outcome => outcome.value));
          }
        });
      } catch (error) {
        await store.transact(state => {
          const run = state.runs[claim.id];
          if (run?.lease?.token !== token || run.status !== 'running') return;
          delete run.lease;
          if (signal?.aborted || run.pendingDelivery) {
            run.status = 'queued';
            for (const id of run.next) {
              if (run.stages[id].status === 'running') run.stages[id].status = 'pending';
            }
            return;
          }
          markFailed(run, run.currentStage, error);
        });
      } finally {
        clearInterval(lease);
        signal?.removeEventListener('abort', stop);
      }
      return true;
    } finally {
      active = false;
    }
  }

  return { tick };
}

function markFailed(run, id, error) {
  const message = String(error?.message ?? error).slice(0, 2400);
  run.status = 'failed';
  run.error = message;
  run.currentStage = id;
  Object.assign(run.stages[id], { status: 'failed', summary: message, finishedAt: new Date().toISOString() });
  record(run, 'stage-error', message, id);
}

function applyParallelResult(run, id, outcome) {
  const finishedAt = new Date().toISOString();
  if (outcome.status === 'rejected') {
    const message = String(outcome.reason?.message ?? outcome.reason).slice(0, 2400);
    Object.assign(run.stages[id], { status: 'failed', summary: message, finishedAt });
    record(run, 'stage-error', message, id);
    return;
  }
  const { result, commit, artifacts } = outcome.value;
  Object.assign(run.stages[id], { status: 'succeeded', summary: result.summary.slice(0, 2400), finishedAt });
  (run.parallelCommits ??= {})[id] = commit;
  run.artifacts.push(...artifacts);
  record(run, 'stage-complete', result.summary, id);
  const running = run.next.find(stage => run.stages[stage].status === 'running');
  if (running) run.currentStage = running;
}

function applyResults(run, pending, outcomes) {
  const finishedAt = new Date().toISOString();
  let continuation;
  for (const [index, outcome] of outcomes.entries()) {
    const id = pending[index];
    if (outcome.status === 'rejected') {
      markFailed(run, id, outcome.reason);
      continue;
    }
    const { result, commit, artifacts } = outcome.value;
    const status = id === 'discovery' && result.questions?.length ? 'waiting' : 'succeeded';
    Object.assign(run.stages[id], { status, summary: result.summary.slice(0, 2400), finishedAt });
    run.checkpoint = commit;
    if (id === 'contracts' && result.result?.planDigest) run.planDigest = result.result.planDigest;
    run.artifacts.push(...artifacts);
    record(run, status === 'waiting' ? 'questions' : 'stage-complete', result.summary, id);

    if (status === 'waiting') {
      const questions = result.questions;
      if (!Array.isArray(questions) || questions.length > 15 ||
        questions.some(q => !q || typeof q.id !== 'string' || !q.id || typeof q.text !== 'string' || !q.text.trim()) ||
        new Set(questions.map(q => q.id)).size !== questions.length) {
        markFailed(run, id, new Error('需求澄清返回了无效的问题列表。'));
        return;
      }
      run.questions = questions;
      run.status = 'waiting';
      return;
    }

    if (id === 'verify') {
      run.verification = {
        ...(result.result ?? {}), stageAttempt: run.stages[id].attempt,
        passed: result.passed, summary: result.summary, at: finishedAt,
      };
      if (!result.passed) {
        run.stages.verify.status = 'failed';
        if (result.result?.infrastructure === true || run.repairCount >= run.maxRepairs) {
          markFailed(run, id, new Error(result.summary));
          return;
        }
        const repairStage = STAGE_GRAPH.onVerificationFailure.stage;
        run.stages[repairStage].status = 'pending';
        continuation = [repairStage];
        record(run, 'repair', `验证失败，安排第 ${run.repairCount + 1} 次修复。`, 'debug');
      } else if (run.stages.debug.status === 'pending') {
        run.stages.debug.status = 'skipped';
      }
    }
    if (id === 'debug') {
      run.repairCount++;
      continuation = [STAGE_GRAPH.onVerificationFailure.next];
    }
    if (id === 'delivery') {
      run.status = 'completed';
      run.deliveryCommit = commit;
      delete run.pendingDelivery;
      run.error = null;
      record(run, 'completed', '交付提交已就绪。', id);
      return;
    }
  }
  if (run.status !== 'failed') advance(run, continuation);
}

function advance(run, continuation) {
  const groupIndex = PIPELINE.findIndex(group => group[0] === run.next[0]);
  run.next = continuation ?? PIPELINE[groupIndex + 1];
  run.currentStage = run.next[0];
  run.status = 'queued';
  run.error = null;
}
