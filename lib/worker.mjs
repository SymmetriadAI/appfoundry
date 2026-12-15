import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { safeDiagnostic } from './codex.mjs';
import { createStageExecutor } from './stage-executor.mjs';
import { collectUploads, publishArtifacts } from './worker-artifacts.mjs';
import { beginStages, failStage, finishParallel, finishStage, interruptStages, LEASE_MS, record } from './scheduler.mjs';
import { createWorkspace, withWorkspaceSignal } from './workspace.mjs';

const expired = lease => !lease || lease.expiresAt <= Date.now();

function abortIfLost(current, token, signal) {
  signal.signal.throwIfAborted();
  if (!current || current.lease?.token !== token || expired(current.lease) || current.status !== 'running') {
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

function settleStage(state, run, id, outcome) {
  finishStage(run, id, outcome);
  if (outcome.status === 'fulfilled') publishArtifacts(state, run, outcome.value.artifacts);
}

export function createWorker(store, { home, executeStage, importRoots = '', workerId = null, referenceRoot }) {
  workerId ??= createHash('sha256').update(`${hostname()}\0${home}`).digest('hex').slice(0, 24);
  let lastHeartbeat = 0;
  let active = false;

  async function tick(signal) {
    if (active || signal?.aborted) return false;
    active = true;
    let claim;
    try {
      let snapshot;
      if (Date.now() - lastHeartbeat > 10_000) {
        snapshot = await store.transact(state => {
          (state.workers ??= {})[workerId] = new Date().toISOString();
          for (const [id, at] of Object.entries(state.workers)) {
            if (Date.now() - Date.parse(at) <= 24 * 3600_000) continue;
            const stillAssigned = Object.values(state.runs).some(run =>
              run.workerId === id && !['completed', 'cancelled'].includes(run.status));
            if (!stillAssigned) delete state.workers[id];
          }
          return state;
        });
        lastHeartbeat = Date.now();
        try {
          await collectUploads(store, snapshot, Date.now(), LEASE_MS * 2);
          const withUploads = new Set(Object.values(snapshot.uploads ?? {}).map(item => item.runId));
          const old = Object.values(snapshot.runs).find(run => !run.archive && !withUploads.has(run.id) &&
            ['completed', 'cancelled'].includes(run.status) && Date.now() - Date.parse(run.updatedAt) > 24 * 3600_000);
          if (old && store.archiveFinished) await store.archiveFinished(old);
        } catch (error) {
          console.error('[appfoundry] 历史记录维护将在下次心跳重试', safeDiagnostic(error.message));
        }
      } else snapshot = await store.read({ compact: true, activeOnly: true });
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
      let renewing = false;
      let expiresAt = claim.lease.expiresAt;
      const lease = setInterval(() => {
        if (Date.now() >= expiresAt) abort.abort(new Error('工作器租约续期超时。'));
        if (renewing || abort.signal.aborted) return;
        renewing = true;
        store.transact(state => {
          const run = state.runs[claim.id];
          abortIfLost(run, token, abort);
          run.lease.expiresAt = Date.now() + LEASE_MS;
          (state.workers ??= {})[workerId] = new Date().toISOString();
          return run.lease.expiresAt;
        }).then(expiry => { expiresAt = expiry; }).catch(error => {
          if (!abort.signal.aborted) console.error('[appfoundry] 租约续期失败', safeDiagnostic(error.message));
        }).finally(() => { renewing = false; });
      }, 5000);
      lease.unref();
      const update = operation => store.transact(state => {
        const run = state.runs[claim.id];
        abortIfLost(run, token, abort);
        return operation(run, state);
      });
      const executor = createStageExecutor({ store, home, executeStage, referenceRoot, signal: abort.signal, update });
      try {
        if (!claim.workspace) {
          const workspace = await withWorkspaceSignal(abort.signal, () => createWorkspace(home, importRoots, claim));
          claim = await update(run => Object.assign(run, workspace));
        }
        if (claim.pendingSpec) claim = await withWorkspaceSignal(abort.signal, () => executor.prepareConfirmedSpecification(claim));
        const pending = claim.next.filter(id => claim.stages[id].status === 'running');
        const parallel = claim.next.length > 1;
        const results = await Promise.allSettled(pending.map(async id => {
          const task = withWorkspaceSignal(abort.signal, () => executor.execute(claim, id));
          if (!parallel) return task;
          // Save each independent commit immediately. Only a failed progress
          // transaction should reject the whole branch at the barrier.
          const save = outcome => update((run, state) => settleStage(state, run, id, outcome));
          return task.then(value => save({ status: 'fulfilled', value }), reason => save({ status: 'rejected', reason }));
        }));
        await store.transact(state => {
          const run = state.runs[claim.id];
          if (run?.lease?.token !== token || run.status !== 'running') return;
          const lost = expired(run.lease) || abort.signal.aborted;
          delete run.lease;
          if (lost || (parallel && results.some(outcome => outcome.status === 'rejected'))) {
            interruptStages(run);
            if (lost) record(run, 'resumed', '工作器已关闭或租约已失效，阶段等待下次启动。');
          } else if (parallel) {
            finishParallel(run);
          } else {
            settleStage(state, run, pending[0], results[0]);
          }
        });
      } catch (error) {
        await store.transact(state => {
          const run = state.runs[claim.id];
          if (run?.lease?.token !== token || run.status !== 'running') return;
          delete run.lease;
          if (abort.signal.aborted || run.pendingDelivery || run.next.length > 1) interruptStages(run);
          else failStage(run, run.currentStage, error);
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
