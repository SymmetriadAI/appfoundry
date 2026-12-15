import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileExists, parseIds, paths, readJSON, within } from '../stage-files.mjs';
import { reactPage, reactStyles, usesReactPrototype } from '../react-prototype.mjs';
import { productSlices } from '../product-slices.mjs';
import { safeDiagnostic } from '../codex.mjs';

// Only an editable source draft can cross retries. A checkpoint still requires
// new builds, both viewport captures, readability checks and independent review.
const file = 'prototype-draft.json';
const maxBytes = 16 * 1024 * 1024;
const identity = run => ({ runId: run.id, checkpoint: run.checkpoint, digest: run.specification.digest });
async function sources(cwd) {
  const { pages } = await readJSON(cwd, paths.pages);
  const ids = parseIds(pages, 'Prototype draft pages');
  assert(pages.length && pages.every(page => page.platform === 'web'));
  return [reactStyles, ...Array.from(ids, reactPage), ...productSlices(pages).map(s => s.source)];
}
const limit = path => path === reactStyles ? 200_000 : 1_000_000;

export async function savePrototypeDraft(home, { run, cwd }, message) {
  const files = {};
  for (const path of await sources(cwd)) {
    files[path] = await readFile(await within(cwd, path, { maxBytes: limit(path) }), 'utf8');
  }
  const draft = JSON.stringify({ ...identity(run), files, feedback: safeDiagnostic(message).slice(0, 8000) });
  assert(Buffer.byteLength(draft) <= maxBytes, 'Prototype draft is too large.');
  const pending = join(home, randomUUID() + '.tmp');
  await writeFile(pending, draft, { mode: 0o600, flag: 'wx' });
  await rename(pending, join(home, file));
}

async function restore(home, { run, cwd, onEvent }) {
  const { files, feedback, ...key } = await readJSON(home, file, maxBytes);
  assert.deepEqual(key, identity(run), 'Prototype draft belongs to another run, checkpoint or approval.');
  const names = await sources(cwd);
  assert.deepEqual(Object.keys(files).sort(), [...names].sort(), 'Unexpected prototype draft files.');
  assert(typeof feedback === 'string' && feedback.length <= 8000);
  for (const path of names) {
    assert(typeof files[path] === 'string' && files[path].trim() && Buffer.byteLength(files[path]) <= limit(path), path);
  }
  await within(cwd, '.appfoundry', { directory: true });
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  await within(cwd, paths.prototype, { directory: true });
  for (const path of names) await writeFile(join(cwd, path), files[path], { flag: 'wx' });
  await onEvent?.({ type: 'prototype-retry', message: '恢复未通过复审的原型源码，重新生成并验证所有截图。' });
  return feedback;
}

export async function withPrototypeDraft(home, ctx, execute) {
  const { stage, run } = ctx;
  if (stage !== 'prototype' || run.mode !== 'new' || run.platforms.length !== 1 ||
      !usesReactPrototype(run) || !run.checkpoint || run.prototypeReview?.feedback) return execute(ctx);
  const prototypeDraft = await fileExists(home, file) ? await restore(home, ctx) : undefined;
  try {
    return await execute({ ...ctx, prototypeDraft });
  } catch (error) {
    if (/^(原型视觉复审未通过。|Prototype readability checks failed)/.test(error.message)) {
      try {
        await savePrototypeDraft(home, ctx, error.message);
      } catch (failure) {
        console.warn('Could not retain the editable prototype draft:', failure.message);
      }
    }
    throw error;
  }
}
