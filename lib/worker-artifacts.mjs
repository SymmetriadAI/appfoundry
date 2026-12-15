import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { MAX_STAGE_IMAGE_BYTES, fileExists, replaceWorkerOutput, within, work } from './stage-files.mjs';
import { snapshotPath } from './stage-checks.mjs';
import { MAX_ARTIFACT_BYTES } from './store.mjs';

const MIMES = new Map([
  ['.md', 'text/markdown'], ['.json', 'application/json'], ['.txt', 'text/plain'],
  ['.yaml', 'text/yaml'], ['.yml', 'text/yaml'], ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'],
  ['.pdf', 'application/pdf'], ['.log', 'text/plain'],
]);
function citedSnapshots(verification) {
  return [...new Set((verification?.review?.findings ?? []).filter(item => item.kind === 'ui' && snapshotPath.test(item.screenshotPath))
    .map(item => item.screenshotPath))];
}

const repairCopy = (path, attempt) => `${work}/verify-${attempt}-${basename(path)}`;

export async function restoreDebugSnapshots(store, cwd, run) {
  const paths = citedSnapshots(run.verification);
  if (!paths.length) return;
  for (const directory of ['test-results', 'test-results/appfoundry']) {
    await mkdir(resolve(cwd, directory)).catch(error => { if (error.code !== 'EEXIST') throw error; });
    await within(cwd, directory, { directory: true });
  }
  for (const path of paths) {
    const attempt = run.verification.stageAttempt;
    const saved = repairCopy(path, attempt);
    let bytes;
    if (await fileExists(cwd, saved)) {
      bytes = await readFile(await within(cwd, saved, { maxBytes: MAX_STAGE_IMAGE_BYTES }));
    } else {
      const entry = run.artifacts.findLast(item => item.stage === 'verify' && item.path === path &&
        (item.stageAttempt === attempt || item.stageAttempt === undefined));
      if (entry) bytes = (await store.getArtifact(run.id, entry.id))?.bytes;
    }
    if (!bytes) throw new Error(`无法恢复验收审查引用的截图：${path}`);
    await replaceWorkerOutput(cwd, path, bytes);
  }
}

export async function checkpointPaths(cwd, run, stage, result) {
  const protocolArtifacts = (result.artifacts ?? []).map(entry => entry.path)
    .filter(path => typeof path === 'string' && path.startsWith(work + '/'));
  if (stage === 'verify' && !result.passed) {
    for (const path of citedSnapshots(result.result)) {
      const saved = repairCopy(path, run.stages.verify.attempt);
      const source = await within(cwd, path, { maxBytes: MAX_STAGE_IMAGE_BYTES });
      await mkdir(resolve(cwd, work), { recursive: true });
      await replaceWorkerOutput(cwd, saved, await readFile(source));
      protocolArtifacts.push(saved);
    }
  }
  return [...protocolArtifacts, ...(result.checkpointPaths ?? [])];
}

export async function collectUploads(store, state, now, maxAge) {
  const stale = Object.entries(state.uploads ?? {}).filter(([, item]) => {
    const run = state.runs[item.runId];
    const ownerActive = run?.status === 'running' && run.lease?.token === item.token && run.lease.expiresAt > now;
    return now - item.at > maxAge && !ownerActive;
  }).slice(0, 32);
  if (!stale.length) return;
  for (const [id, item] of stale) {
    const run = state.runs[item.runId];
    // Archive maintenance waits until outstanding transfers for the run have settled.
    if (run?.archive) continue;
    const published = run?.artifacts?.some(file => file.id === id) || run?.pendingDelivery?.artifacts.some(file => file.id === id);
    if (!published) await store.deleteArtifact(item.runId, id);
    await store.transact(current => { delete current.uploads?.[id]; });
  }
}

// Commit the visible files and release their upload reservations in the
// same transaction as the checkpoint. Unpublished uploads remain collectible.
export function publishArtifacts(state, run, files, { draft = false } = {}) {
  for (const file of files) {
    run.artifacts.push(draft ? { ...file, draft: true, label: '首稿 · ' + file.label } : file);
    delete state.uploads?.[file.id];
  }
}

export async function uploadArtifacts({ store, update, signal }, tree, run, stage, artifacts, report) {
  const entries = [];
  for (const entry of artifacts ?? []) {
    signal.throwIfAborted();
    const path = await within(tree, entry?.path, { minBytes: 0, maxBytes: Infinity });
    const mime = MIMES.get(extname(path).toLowerCase());
    if (!mime) throw new Error('不支持的产物类型：' + entry.path);
    if ((await lstat(path)).size > MAX_ARTIFACT_BYTES) {
      await report?.({ type: 'artifact-limit', message: '产物超过控制台预览上限，已留在项目目录：' + entry.path });
      continue;
    }
    entries.push({ entry, id: randomUUID(), path, mime });
  }
  if (entries.length && store.deleteArtifact) {
    await update((current, state) => {
      for (const { id } of entries) {
        (state.uploads ??= {})[id] = { runId: current.id, token: current.lease.token, at: Date.now() };
      }
    });
  }
  const published = [];
  for (const { entry, id, path, mime } of entries) {
    signal.throwIfAborted();
    await store.putArtifact(run.id, id, await readFile(path, { signal }), mime, signal);
    published.push({
      id, stage, stageAttempt: run.stages[stage].attempt, path: entry.path, label: String(entry.label ?? entry.path).slice(0, 180),
      kind: mime.startsWith('image/') ? 'image' : String(entry.kind ?? 'document').slice(0, 40),
      createdAt: new Date().toISOString(),
    });
  }
  return published;
}
