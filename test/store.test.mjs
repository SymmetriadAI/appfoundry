import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createStore } from '../lib/store.mjs';

const run = promisify(execFile);
const storeModule = new URL('../lib/store.mjs', import.meta.url).href;

test('a competing first connection does not lose a local worker update during WAL startup', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-store-wal-'));
  const first = new DatabaseSync(join(home, 'state.sqlite'));
  first.exec('BEGIN IMMEDIATE');
  const release = setTimeout(() => first.exec('COMMIT'), 100);
  try {
    const store = createStore({ home, url: '', key: '' });
    let calls = 0;
    await store.transact(state => { state.count = ++calls; });
    assert.equal(calls, 1);
    assert.equal((await store.read()).count, 1);
    assert.equal(first.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  } finally {
    clearTimeout(release);
    first.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('independent local processes serialize updates and retain artifacts on restart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-store-'));
  try {
    const code = `
      import {createStore} from ${JSON.stringify(storeModule)};
      const store = createStore({home: process.argv[1], url: '', key: ''});
      for (let i = 0; i < 30; i++) {
        await store.transact(state => { state.count = (state.count || 0) + 1; });
      }
    `;
    await Promise.all(Array.from({ length: 3 }, () => run(
      process.execPath, ['--input-type=module', '-e', code, home],
    )));
    const store = createStore({ home, url: '', key: '' });
    assert.equal((await store.read()).count, 90);
    await assert.rejects(store.transact(state => {
      state.count = -1;
      throw new Error('rollback');
    }), /rollback/);
    assert.equal((await store.read()).count, 90);

    const bytes = Uint8Array.from([0, 4, 255]);
    await store.putArtifact('test-run', 'test-artifact', bytes, 'image/png');
    const reopened = createStore({ home, url: '', key: '' });
    assert.deepEqual(await reopened.getArtifact('test-run', 'test-artifact'), { bytes, mime: 'image/png' });
    assert.equal(await reopened.getArtifact('test-run', 'absent'), null);
    await assert.rejects(reopened.getArtifact('test-run', '..'), /Invalid artifact identity/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('Supabase applies concurrent updates through versioned compare-and-swap', async (t) => {
  let row = { version: 0, body: { runs: {} } };
  let conflicts = 0;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const target = new URL(url);
    assert.equal(options.headers.apikey, 'sb_secret_test_only');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(target.pathname, '/rest/v1/appfoundry_state');
    assert.equal(target.searchParams.get('id'), 'eq.1');

    if (options.method === 'PATCH') {
      assert.equal(options.headers.Prefer, 'return=representation');
      if (target.searchParams.get('version') !== `eq.${row.version}`) {
        conflicts += 1;
        return Response.json([]);
      }
      row = JSON.parse(options.body);
      return Response.json([{ version: row.version }]);
    }
    return Response.json([row]);
  });

  const store = createStore({ url: 'https://example.test', key: 'sb_secret_test_only' });
  await Promise.all([
    store.transact(state => { state.runs.first = { stage: 'discovery' }; }),
    store.transact(state => { state.runs.second = { stage: 'design' }; }),
  ]);
  assert.equal(conflicts, 1);
  assert.equal(row.version, 2);
  assert.deepEqual(await store.read(), {
    runs: { first: { stage: 'discovery' }, second: { stage: 'design' } },
  });
});

test('Supabase keeps artifact traffic on authenticated storage routes', async (t) => {
  const binary = Uint8Array.from([137, 80, 78, 71]);
  let upload;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    assert.equal(options.headers.apikey, 'sb_secret_test_only');
    const { pathname } = new URL(url);
    if (options.method === 'POST') {
      assert.equal(pathname, '/storage/v1/object/appfoundry-artifacts/run/preview.png');
      assert.equal(options.headers['x-upsert'], 'true');
      upload = { bytes: options.body, mime: options.headers['Content-Type'] };
      return Response.json({ Key: 'appfoundry-artifacts/run/preview.png' });
    }
    if (pathname.endsWith('/absent.png')) {
      return Response.json({ statusCode: '404' }, { status: 400 });
    }
    assert.equal(pathname, '/storage/v1/object/authenticated/appfoundry-artifacts/run/preview.png');
    return new Response(upload.bytes, { headers: { 'Content-Type': upload.mime } });
  });

  const store = createStore({ url: 'https://example.test', key: 'sb_secret_test_only' });
  await store.putArtifact('run', 'preview.png', binary, 'image/png');
  assert.deepEqual(await store.getArtifact('run', 'preview.png'), { bytes: binary, mime: 'image/png' });
  assert.equal(await store.getArtifact('run', 'absent.png'), null);
});

test('terminal history compaction preserves details, idempotency metadata and artifact access across restart', async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-history-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const run = { id: 'complete', title: 'Archived', status: 'completed', createdAt: '2025-01-01', updatedAt: '2025-01-02',
    events: [{ message: 'verified' }], specRequest: { id: 'request' }, artifacts: [{ id: 'report' }] };
  await store.transact(state => { state.runs[run.id] = run; });
  await store.putArtifact(run.id, 'report', Buffer.from('ok'), 'text/plain');
  await store.archiveFinished(run);
  assert.equal(Object.keys((await store.read({ compact: true, activeOnly: true })).runs).length, 0);
  const compact = (await store.read({ compact: true })).runs.complete;
  assert.ok(compact.archive);
  assert.equal(compact.events, undefined);
  assert.deepEqual(compact.specRequest, run.specRequest);
  const reopened = createStore({ home, url: '', key: '' });
  assert.deepEqual((await reopened.read({ runId: run.id })).runs.complete, run);
  assert.equal(Buffer.from((await reopened.getArtifact(run.id, 'report')).bytes).toString(), 'ok');
});

test('mixed active and archived list pages, terminal mutations and idempotent starts survive history eviction', async t => {
  const { createController } = await import('../lib/engine.mjs');
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-history-list-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const api = createController(store);
  const input = { requestId: '68149e6f-07f5-4266-b1e4-e008a5283e70', title: 'Archived project', idea: 'A journal', platforms: ['web'] };
  const archived = await api.start(input);
  await api.cancel({ runId: archived.id });
  await store.archiveFinished((await store.read()).runs[archived.id]);
  const active = await api.start({ ...input, requestId: undefined, title: 'Second project' });
  const first = await api.list({ limit: 1 });
  const next = await api.list({ limit: 1, cursor: first.nextCursor });
  assert.deepEqual([...first.runs, ...next.runs].map(run => run.id), [active.id, archived.id]);
  assert.equal((await api.list({ cursor: archived.id })).runs.length, 0);
  assert.equal((await api.start(input)).status, 'cancelled');
  await assert.rejects(api.cancel({ runId: archived.id }), { status: 409 });
  await assert.rejects(api.start({ ...input, idea: 'Different content' }), { status: 409 });
});
