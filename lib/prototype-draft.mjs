import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileExists, parseIds, paths, readJSON, within } from './stage-files.mjs';
import { reactComponents, reactPage, reactStyles, usesReactPrototype } from './react-prototype.mjs';
import { productSlices } from './product-slices.mjs';
import { contentDigest } from './assurance.mjs';
import { safeDiagnostic } from './codex.mjs';

// Only an editable source draft can cross retries. A checkpoint still requires
// new builds, both viewport captures, readability checks and independent review.
const maxBytes = 16 * 1024 * 1024;
const identity = run => ({ runId: run.id, checkpoint: run.checkpoint, digest: run.specification.digest });
const filename = run => run.protocolVersion >= 34
  ? 'prototype-draft-' + contentDigest(identity(run)) + '.json' : 'prototype-draft.json';

function eligible({ stage, run }) {
  return stage === 'prototype' && run.mode === 'new' && run.platforms.length === 1 && usesReactPrototype(run) &&
    run.checkpoint && run.specification?.digest && !run.prototypeReview?.feedback;
}

async function sources(cwd, shared) {
  const { pages } = await readJSON(cwd, paths.pages);
  const ids = parseIds(pages, 'Prototype draft pages');
  assert(pages.length && pages.every(page => page.platform === 'web'));
  return [reactStyles, ...Array.from(ids, reactPage), ...productSlices(pages).map(s => s.source), ...(shared ? [reactComponents] : [])];
}
const limit = path => path === reactStyles ? 200_000 : 1_000_000;

async function savePrototypeDraft(home, { run, cwd, signal }, message) {
  const files = {};
  for (const path of await sources(cwd, run.protocolVersion >= 34 && await fileExists(cwd, reactComponents))) {
    files[path] = await readFile(await within(cwd, path, { maxBytes: limit(path) }), 'utf8');
  }
  const draft = JSON.stringify({ ...identity(run), files, feedback: safeDiagnostic(message).slice(0, 8000) });
  assert(Buffer.byteLength(draft) <= maxBytes, 'Prototype draft is too large.');
  const pending = join(home, randomUUID() + '.tmp');
  await writeFile(pending, draft, { mode: 0o600, flag: 'wx' });
  try {
    signal?.throwIfAborted();
    await rename(pending, join(home, filename(run)));
  } catch (error) {
    await unlink(pending).catch(() => {});
    throw error;
  }
}

async function inspectDraft(home, { run, cwd }) {
  const { files, feedback, ...key } = await readJSON(home, filename(run), maxBytes);
  assert.deepEqual(key, identity(run), 'Prototype draft belongs to another run, checkpoint or approval.');
  const names = await sources(cwd, run.protocolVersion >= 34 && Object.hasOwn(files, reactComponents));
  assert.deepEqual(Object.keys(files).sort(), [...names].sort(), 'Unexpected prototype draft files.');
  assert(typeof feedback === 'string' && feedback.length <= 8000);
  for (const path of names) {
    assert(typeof files[path] === 'string' && files[path].trim() && Buffer.byteLength(files[path]) <= limit(path), path);
  }
  return { names, files, feedback };
}

async function restore(home, ctx) {
  const { cwd, run, onEvent, signal } = ctx;
  let draft;
  try {
    draft = await inspectDraft(home, ctx);
  } catch (error) {
    if (run.protocolVersion < 34) throw error;
    await onEvent?.({ type: 'prototype-retry', message: '原型草稿校验失败，将从已确认的页面规划重新生成。' });
    return;
  }
  signal?.throwIfAborted();
  const { names, files, feedback } = draft;
  await within(cwd, '.appfoundry', { directory: true });
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  await within(cwd, paths.prototype, { directory: true });
  for (const path of names) await writeFile(join(cwd, path), files[path], { flag: 'wx' });
  await onEvent?.({ type: 'prototype-retry', message: '已恢复同一检查点的原型源码，将重新验证各视口截图和交互。' });
  return feedback;
}

export async function withPrototypeDraft(home, ctx, execute) {
  if (!eligible(ctx)) return execute(ctx);
  const file = filename(ctx.run);
  const prototypeDraft = await fileExists(home, file) ? await restore(home, ctx) : undefined;
  try {
    return await execute({ ...ctx, prototypeDraft });
  } catch (error) {
    const visual = /^(原型视觉复审未通过。|Prototype readability checks failed)/.test(error.message);
    const interaction = /^(?:[a-z0-9-]+ failed at (?:operation step \d+|records|initial)|Task comparison failed for )/.test(error.message);
    if (!ctx.signal?.aborted && (visual || ctx.run.protocolVersion >= 34 && interaction)) {
      try {
        await savePrototypeDraft(home, ctx, error.message);
        await ctx.onEvent?.({ type: 'prototype-retry', message: '工作器仅保留可编辑的原型源码，重试时重新验证。' });
      } catch (failure) {
        console.warn('Could not retain the editable prototype draft:', safeDiagnostic(failure.message));
      }
    }
    throw error;
  }
}

// Retain the cache until the worker has created a complete stage checkpoint.
export async function discardPrototypeDraft(home, run) {
  if (run.protocolVersion < 34 || !eligible({ stage: 'prototype', run })) return;
  await unlink(join(home, filename(run))).catch(error => {
    if (error.code !== 'ENOENT') console.warn('Could not discard prototype draft:', safeDiagnostic(error.message));
  });
}
