// Run the shared media histories against an installed copy of the Yingji pilot.
// Publishing a photo is also publishing a post. One replay exercises both contracts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { flowJourney } from '../../lib/user-flows.mjs';

assert(process.argv[2], 'Use node examples/industry/media.mjs <installed Yingji directory>');
const api = resolve(process.argv[2], 'apps/api');
const load = name => import(pathToFileURL(join(api, name + '.mjs')));
const sharp = createRequire(join(api, 'package.json'))('sharp');
const { loadConfig } = await load('src/config');
const { initializeLocal, readInbox } = await load('src/local-cli');
const { openLocalDatabase } = await load('src/db');
const { createApiServer } = await load('src/server');
const { request } = await load('test/http');
const directory = await mkdtemp(join(tmpdir(), 'af-media-'));
const origin = 'http://localhost:3000';
const results = [];
function check(id, history, outcome, facts) {
  const expected = flowJourney(id, 'person');
  assert.deepEqual(history, [...expected.given, expected.event], id);
  assert.deepEqual({ outcome, facts, effects: {} },
    { outcome: expected.outcome, facts: expected.facts, effects: expected.effects }, id);
  results.push({ id, outcome, facts });
}

let app, db;
try {
  const config = loadConfig({ APP_MODE: 'local', LOCAL_DATA_DIR: directory, APP_ORIGIN: origin });
  await initializeLocal(config);
  app = await createApiServer({ config });
  db = openLocalDatabase(directory);
  const call = (method, path, options) => request(app.server, method, '/api/v1' + path, { origin, ...options });
  async function signIn(email) {
    assert.equal((await call('POST', '/auth/email-code', { body: { email } })).status, 202);
    const code = await readInbox(email, config, Date.now);
    const response = await call('POST', '/auth/email-code/verify', { body: { email, code } });
    assert.equal(response.status, 200);
    return response.headers['set-cookie'].split(';')[0];
  }
  const owner = await signIn('demo@example.com');
  const reader = await signIn('alice@example.com');
  const key = randomUUID();
  const description = '河岸 📷 ' + key;
  const jpeg = background => sharp({ create: { width: 800, height: 600, channels: 3, background } }).jpeg().toBuffer();
  async function upload(bytes) {
    const body = new FormData();
    body.set('description', description);
    body.set('file', new Blob([bytes], { type: 'image/jpeg' }), 'river.jpg');
    const wire = new Request(origin, { method: 'POST', body });
    return call('POST', '/photos', { cookie: owner, body: Buffer.from(await wire.arrayBuffer()),
      headers: { 'Content-Type': wire.headers.get('content-type'), 'Idempotency-Key': key } });
  }

  // Count all new records in this isolated store, including duplicates with a different key.
  const count = async () => (await db.query(
    "SELECT (SELECT COUNT(*) FROM photos) AS posts, COUNT(*) AS files FROM media_objects WHERE variant = 'original'"))[0];
  const before = await count();
  const original = await jpeg('#295477');
  assert.equal((await upload(original)).status, 201); // discard the first receipt
  const [committed] = await db.query("SELECT id FROM photos WHERE request_key = ? AND status = 'published'", key);
  assert(committed);
  const fileId = async () => {
    const rows = await db.query("SELECT id FROM media_objects WHERE photo_id = ? AND variant = 'original'", committed.id);
    assert.equal(rows.length, 1);
    return rows[0].id;
  };
  const objectId = await fileId();
  const detail = '/photos/' + committed.id;
  const links = [detail, detail + '/media/original', detail + '/media/thumbnail'];
  const get = (path, cookie = owner) => call('GET', path, { cookie });
  const saved = await Promise.all(links.map(path => get(path)));
  assert(saved.every(r => r.status === 200));
  assert(saved[1].bytes.equals(original));
  assert.equal((await sharp(saved[2].bytes).metadata()).format, 'jpeg');

  const replay = await upload(original);
  assert.equal(replay.status, 200);
  const same = replay.json().photoId === committed.id;
  const after = await count();
  const feed = await get('/feed?limit=4', reader);
  const post = await get(detail, reader);
  assert.equal(feed.status, 200);
  assert.equal(post.status, 200);
  check('post-retry', ['publish-post','lose-publish-reply','retry-post'], 'accept', {
    posts: after.posts - before.posts, 'reader-entries': feed.json().items.filter(item => item.id === committed.id).length,
    'same-id': same, 'body-intact': post.json().description === description,
  });
  check('upload-retry', ['publish','drop-response','retry-same-id'], 'accept', {
    files: after.files - before.files, 'same-id': same && await fileId() === objectId,
  });

  const other = await jpeg('#df8522');
  assert(!original.equals(other));
  const conflict = await upload(other);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json().error.code, 'idempotency-conflict');
  const reread = await get(links[1]);
  assert.equal(reread.status, 200);
  check('upload-key-conflict', ['commit-original','choose-alternate','reuse-upload-key'], 'reject', {
    files: (await count()).files - before.files, 'original-intact': reread.bytes.equals(original),
  });

  assert.equal((await call('DELETE', detail, { cookie: owner })).status, 204);
  const denied = await Promise.all(links.map(path => get(path)));
  const absent = await get('/photos/photo_' + randomUUID().replaceAll('-', ''));
  assert.equal(absent.status, 404);
  assert.equal(absent.json().error.code, 'denied');
  for (const r of denied) {
    assert.equal(r.status, 404);
    assert.deepEqual(r.json(), absent.json());
    assert.equal(r.headers.location, undefined);
  }
  // Error envelopes are not file bytes.
  const mediaBytes = r => r.headers['content-type'].startsWith('application/json') ? 0 : r.bytes.length;
  check('deleted-file-links', ['publish','save-links','remove-photo','reopen'], 'deny', {
    bytes: mediaBytes(denied[1]), 'preview-bytes': mediaBytes(denied[2]),
    metadata: Object.keys(denied[0].json()).some(key => key !== 'error'),
  });
  console.log(JSON.stringify({ market: 'toc', layer: 'backend', results }, null, 2));
} finally {
  await app?.dispose();
  await db?.close();
  await rm(directory, { recursive: true, force: true });
}
