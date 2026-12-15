import { contentDigest } from './assurance.mjs';
import { dependencyWaves } from './dependency-waves.mjs';
import { assert } from './stage-files.mjs';

// A task reads immutable values, never the mutable output directory of a
// concurrent author. Only the caller publishes results after the graph joins.
export async function executeTasks(nodes, perform, {
  signal, concurrency = 2, previous = [], invalidate = [], onProgress, current,
} = {}) {
  assert(Number.isSafeInteger(concurrency) && concurrency > 0, 'Invalid task concurrency.');
  const plan = structuredClone(nodes);
  dependencyWaves(plan);
  const pending = new Map(plan.map(node => [node.id, node]));
  const prior = new Map(previous.map(item => [item.id, item]));
  const forced = new Set(invalidate);
  assert(invalidate.every(id => pending.has(id)), 'Cannot invalidate an unknown task.');
  const done = new Map(), running = new Map();
  const stop = new AbortController();
  const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const snapshot = contentDigest(plan);

  async function execute(node) {
    const { id, requires } = node;
    active.throwIfAborted();
    const inputs = requires.map(key => done.get(key));
    const key = contentDigest({ node, dependencies: inputs.map(item => item.digest) });
    const old = prior.get(id);
    if (requires.some(dep => forced.has(dep))) forced.add(id);
    const reuse = !forced.has(id) && old?.key === key &&
      old.digest === contentDigest({ key, value: old.value });
    await onProgress?.({ id, key, status: reuse ? 'reused' : 'running' });
    active.throwIfAborted();
    const deps = Object.fromEntries(inputs.map(item => [item.id, structuredClone(item.value)]));
    const value = reuse ? structuredClone(old.value) : await perform(structuredClone(node), deps, active);
    active.throwIfAborted();
    assert(value !== undefined, 'Task produced no output: ' + id);
    const result = { id, key, digest: contentDigest({ key, value }), value: structuredClone(value) };
    if (!reuse) await onProgress?.({ id, key, status: 'succeeded', digest: result.digest });
    done.set(id, result);
  }

  try {
    while (pending.size || running.size) {
      active.throwIfAborted();
      for (const [id, node] of pending) {
        if (running.size === concurrency) break;
        if (!node.requires.every(dep => done.has(dep))) continue;
        pending.delete(id);
        running.set(id, execute(node).then(() => id));
      }
      running.delete(await Promise.race(running.values()));
    }
    // A retry or approval revision can supersede even a successful last task.
    const latest = current ? await current() : nodes;
    active.throwIfAborted();
    assert(snapshot === contentDigest(latest), 'Task inputs changed before publication.');
    return plan.map(node => done.get(node.id));
  } catch (error) {
    stop.abort(error);
    await Promise.allSettled(running.values());
    throw error;
  }
}
