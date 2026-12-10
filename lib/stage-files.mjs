import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { configuredTimeout, processEnvironment, runProcess } from './codex.mjs';

export const work = '.appfoundry';
export const paths = {
  product: `${work}/PRODUCT.md`,
  brief: `${work}/brief.json`,
  design: `${work}/DESIGN.md`,
  tokens: `${work}/design-tokens.json`,
  specification: `${work}/DESIGN-GUIDELINES.md`,
  screenDoc: `${work}/SCREENS.md`,
  pages: `${work}/pages.json`,
  prototype: `${work}/prototype`,
  prototypeIndex: `${work}/prototype/images.json`,
  api: `${work}/INTERFACES.md`,
  openapi: `${work}/openapi.json`,
  fixtures: `${work}/fixtures.json`,
  acceptance: `${work}/ACCEPTANCE.md`,
  implementation: `${work}/implementation.json`,
  checks: `${work}/checks.json`,
  verification: `${work}/verification.json`,
  release: `${work}/DELIVERY.md`,
};

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function describes(value) {
  return typeof value === 'string' && Boolean(value.trim());
}

export function isSlug(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value);
}

export function parseIds(records, label) {
  assert(Array.isArray(records) && records.length, `${label} must be a non-empty array.`);
  const ids = new Set();
  for (const record of records) {
    assert(isRecord(record) && isSlug(record.id), `${label} entries need a lowercase kebab-case id.`);
    assert(!ids.has(record.id), `${label} contains duplicate id ${record.id}.`);
    ids.add(record.id);
  }
  return ids;
}

export async function within(cwd, name, { directory = false, minBytes = 1, maxBytes = 5_000_000 } = {}) {
  assert(describes(name) && !isAbsolute(name) && !name.includes('\\'), `Expected a repository-relative path: ${name}.`);
  assert(name !== '.' || directory, `Expected a repository-relative file: ${name}.`);
  assert(!name.split('/').some((token) => ['..', '.git', 'node_modules'].includes(token)),
    `Path is outside the supported repository area: ${name}.`);
  const root = await realpath(cwd);
  const absolute = resolve(root, name);
  const info = await lstat(absolute).catch((error) => {
    if (error.code === 'ENOENT') throw new Error(`Required stage output is missing: ${name}.`);
    throw error;
  });
  const actual = await realpath(absolute);
  const rel = relative(root, actual);
  assert(actual === absolute && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel), `Path must stay in the worktree without symlinks: ${name}.`);
  assert(directory ? info.isDirectory() : info.isFile() && info.size >= minBytes && info.size <= maxBytes,
    `Invalid ${directory ? 'directory' : 'file'}: ${name}.`);
  return absolute;
}

export async function readJSON(cwd, path, maxBytes) {
  const file = await within(cwd, path, { maxBytes });
  try { return JSON.parse(await readFile(file, 'utf8')); } catch {
    throw new Error(`Invalid JSON in ${path}.`);
  }
}

export async function replaceWorkerOutput(cwd, path, bytes) {
  const parent = path.slice(0, path.lastIndexOf('/'));
  await within(cwd, parent, { directory: true });
  const name = resolve(cwd, path);
  const info = await lstat(name).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  assert(!info || info.isFile(), `Refusing to overwrite a special file: ${path}.`);
  await writeFile(name, bytes);
}

export async function artifact(cwd, path, label, kind = 'document') {
  await within(cwd, path);
  return { path, label, kind };
}

function git(cwd, ...args) {
  return runProcess('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: processEnvironment(['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY']),
    timeout: configuredTimeout('APPFOUNDRY_GIT_TIMEOUT_MS', 30_000),
    maxOutput: 4_000_000,
  }).then((result) => {
    if (result.code !== 0) throw new Error(`Git inspection failed: ${result.stderr.trim()}`);
    return result.stdout;
  });
}

export async function head(cwd) {
  return (await git(cwd, 'rev-parse', 'HEAD')).trim();
}

export async function changedPaths(cwd, requiredFiles = []) {
  const [tracked, untracked, required] = await Promise.all([
    git(cwd, 'diff', '--no-renames', '--name-only', '-z', 'HEAD'),
    git(cwd, 'ls-files', '--others', '--exclude-standard', '-z'),
    requiredFiles.length ? git(cwd, '--literal-pathspecs', 'ls-files', '--others', '-z', '--', ...requiredFiles) : '',
  ]);
  return [...new Set([tracked, untracked, required].flatMap(list => list.split('\0')).filter(Boolean))];
}

export async function trackedPaths(cwd) {
  return (await git(cwd, 'ls-files', '-z')).split('\0').filter(Boolean);
}

export async function fingerprint(cwd, pathsToProtect) {
  const contents = await Promise.all(pathsToProtect.map(async (name) => {
    const file = await within(cwd, name, { minBytes: 0, maxBytes: Infinity });
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return [name, hash.digest('hex')];
  }));
  return new Map(contents);
}

export async function fileExists(cwd, path) {
  const full = resolve(cwd, path);
  return (await stat(full).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  }))?.isFile() ?? false;
}
