import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { POST } from '../api/control.mjs';
import { codexBinary, runProcess, safeDiagnostic } from '../lib/codex.mjs';
import { MAX_CONTROL_BYTES } from '../lib/control.mjs';
import { createController } from '../lib/engine.mjs';
import { createStore, MAX_ARTIFACT_BYTES } from '../lib/store.mjs';
import { fileExists, replaceWorkerOutput } from '../lib/stage-files.mjs';

test('explicit CLI selection takes precedence over the active desktop runtime and PATH', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'appfoundry-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const binary = join(dir, 'codex');
  await writeFile(binary, '', { mode: 0o700 });
  const env = { PATH: dir, CODEX_APP_RUNTIME_CLI_PATH: process.execPath };
  assert.equal(await codexBinary(undefined, env), process.execPath);
  assert.equal(await codexBinary(undefined, { ...env, CODEX_BIN: 'pinned' }), 'pinned');
  assert.equal(await codexBinary('explicit', { ...env, CODEX_BIN: 'pinned' }), 'explicit');
  for (const invalid of [undefined, 'relative', dir, join(dir, 'missing')]) {
    assert.equal(await codexBinary(undefined, { ...env, CODEX_APP_RUNTIME_CLI_PATH: invalid }), binary);
  }
});

test('hosted control authenticates before parsing and transports heavily escaped text intact', async t => {
  const keys = ['APPFOUNDRY_TOKEN', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY'];
  const saved = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i];
  }));
  const request = (body, options = {}) => new Request('https://console.example/api/control', {
    method: 'POST', body, headers: { 'Content-Type': 'application/json ; charset=utf-8', Authorization: 'Bearer local-test-token', ...options },
  });
  delete process.env.APPFOUNDRY_TOKEN;
  assert.equal((await POST(request('{}'))).status, 503);
  Object.assign(process.env, { APPFOUNDRY_TOKEN: 'local-test-token', SUPABASE_URL: 'https://storage.example', SUPABASE_SECRET_KEY: 'test-only-key' });
  assert.equal((await POST(request('{}', { Authorization: '' }))).status, 401);
  assert.equal((await POST(request('{}', { 'Content-Type': 'text/plain' }))).status, 415);
  assert.equal((await POST(request(' '.repeat(MAX_CONTROL_BYTES + 1)))).status, 413);
  const body = '\n'.repeat(MAX_ARTIFACT_BYTES);
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/rest/v1/')
    ? Response.json([{ version: 1, body: { runs: { run: { id: 'run', artifacts: [{ id: 'report', path: 'report.json' }] } } } }])
    : new Response(body, { headers: { 'Content-Type': 'Application/JSON; charset=utf-8' } }));
  const response = await POST(request(JSON.stringify({ action: 'artifact', runId: 'run', artifactId: 'report' })));
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.encoding, 'base64');
  assert.equal(Buffer.from(data.content, 'base64').toString(), body);
});

test('SQLite initialization retries after a transient path failure and list cursors keep tied timestamps', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'appfoundry-recovery-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const path = join(tmp, 'store');
  await writeFile(path, 'temporary obstruction');
  const store = createStore({ home: path, url: '', key: '' });
  await assert.rejects(store.read());
  assert.equal(await fileExists(tmp, 'store/file'), false);
  await rm(path);
  await replaceWorkerOutput(tmp, 'root.txt', 'ready');
  const api = createController(store);
  await store.transact(state => {
    for (const id of ['A', 'B', 'C']) state.runs[id] = { id, title: id, createdAt: '2026-12-01', status: 'queued' };
  });
  const first = await api.list({ limit: 2 });
  const rest = await api.list({ limit: 2, cursor: first.nextCursor });
  assert.deepEqual([...first.runs, ...rest.runs].map(run => run.id), ['C', 'B', 'A']);
  assert.equal(rest.nextCursor, undefined);
});

test('diagnostics redact runtime credentials and child cancellation settles promptly', async () => {
  assert.equal(safeDiagnostic('Bearer ' + 'x'.repeat(20)), 'Bearer [redacted]');
  await assert.rejects(runProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    cwd: process.cwd(), env: {}, timeout: 100,
  }), /exceeded/);
});
