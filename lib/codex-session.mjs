import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hash = value => createHash('sha256').update(value).digest('hex');
const sessions = new WeakMap();

// A handle belongs to a single author loop. No lookup by run id, latest
// thread, user-supplied UUID or checkpoint, even when a stage restarts.
export function authorSession() {
  const handle = Object.freeze({});
  sessions.set(handle, { busy: false });
  return handle;
}

export async function beginTurn(handle, scope, images, followUp) {
  const state = sessions.get(handle);
  if (!state) return;
  if (state.busy) throw new Error('Concurrent calls cannot share an author session.');
  const last = state.last;
  state.last = undefined;
  if (scope.imageGeneration || process.env.APPFOUNDRY_CODEX_SESSION === 'off') return;
  state.busy = true;
  try {
    const files = [];
    for (const image of images) files.push(hash(await readFile(resolve(scope.cwd, image))));
    const key = hash(JSON.stringify({ ...scope, cwd: await realpath(scope.cwd), files }));
    const previous = followUp?.trim() && last?.key === key ? last : undefined;
    return {
      previous,
      commit(id, usage) {
        if (typeof id === 'string' && uuid.test(id) && usage && (!previous || previous.id === id)) {
          state.last = { key, id, usage };
        }
      },
      release() { state.busy = false; },
    };
  } catch (error) {
    state.busy = false;
    throw error;
  }
}

// exec resume emits *thread* totals. Never subtract the previous invocation's
// delta or report a counter reset as a cache hit.
export function turnUsage(totals, previous) {
  const result = {};
  for (const name of ['input_tokens', 'cached_input_tokens', 'output_tokens']) {
    const start = previous ? previous[name] : 0;
    const end = totals[name];
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && end >= start && start >= 0) {
      result[name] = end - start;
    }
  }
  if (result.cached_input_tokens > result.input_tokens) delete result.cached_input_tokens;
  return result;
}
