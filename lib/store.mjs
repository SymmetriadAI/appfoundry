import { chmodSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const INITIAL = '{"runs":{}}';
const BUCKET = 'appfoundry-artifacts';
const STATE_PATH = '/rest/v1/appfoundry_state?id=eq.1';
const CAS_ATTEMPTS = 12;

export const MAX_ARTIFACT_BYTES = 3 * 1024 * 1024;

function updateState(updater, state) {
  const result = updater(state);
  if (result && typeof result.then === 'function') {
    throw new TypeError('Store updater must run synchronously.');
  }
  return result;
}

function artifactKey(runId, id) {
  if (
    typeof runId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(runId) ||
    typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,180}$/.test(id) || id === '.' || id === '..'
  ) {
    throw new TypeError('Invalid artifact identity.');
  }
  return `${runId}/${id}`;
}

function validateArtifact(bytes, mime) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_ARTIFACT_BYTES) {
    throw new RangeError('Artifact exceeds the 3 MiB limit or is not binary data.');
  }
  if (typeof mime !== 'string' || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/i.test(mime)) {
    throw new TypeError('Invalid artifact media type.');
  }
}

function localStore(home) {
  let database;
  function connect() {
    database ??= (async () => {
      const { DatabaseSync } = await import('node:sqlite');
      mkdirSync(home, { recursive: true, mode: 0o700 });
      const location = join(home, 'state.sqlite');
      const db = new DatabaseSync(location);
      chmodSync(location, 0o600);
      db.exec(`
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL) STRICT;
        INSERT OR IGNORE INTO snapshot (id, body) VALUES (1, '${INITIAL}');
        CREATE TABLE IF NOT EXISTS artifacts (key TEXT PRIMARY KEY, bytes BLOB NOT NULL, mime TEXT NOT NULL) STRICT;
      `);
      return {
        db,
        select: db.prepare('SELECT body FROM snapshot WHERE id = 1'),
        update: db.prepare('UPDATE snapshot SET body = ? WHERE id = 1'),
        put: db.prepare(`
          INSERT INTO artifacts (key, bytes, mime) VALUES (?, ?, ?)
          ON CONFLICT (key) DO UPDATE SET bytes = excluded.bytes, mime = excluded.mime
        `),
        get: db.prepare('SELECT bytes, mime FROM artifacts WHERE key = ?'),
      };
    })();
    return database;
  }

  return {
    async read() {
      const { select } = await connect();
      return JSON.parse(select.get().body);
    },

    async transact(updater) {
      const { db, select, update } = await connect();
      db.exec('BEGIN IMMEDIATE');
      try {
        const { body } = select.get();
        const state = JSON.parse(body);
        const result = updateState(updater, state);
        const next = JSON.stringify(state);
        if (next !== body) update.run(next);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    async putArtifact(runId, id, bytes, mime) {
      validateArtifact(bytes, mime);
      const { put } = await connect();
      put.run(artifactKey(runId, id), bytes, mime);
    },

    async getArtifact(runId, id) {
      const { get } = await connect();
      const artifact = get.get(artifactKey(runId, id));
      return artifact ? { bytes: artifact.bytes, mime: artifact.mime } : null;
    },
  };
}

function supabaseStore(url, key) {
  const endpoint = new URL(url);
  const isLocal = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  if (
    (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && isLocal)) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/'
  ) {
    throw new Error('SUPABASE_URL must be an HTTPS origin, or the local Supabase CLI origin.');
  }
  const authentication = { apikey: key };
  if (key.startsWith('eyJ')) authentication.Authorization = `Bearer ${key}`;

  async function request(path, { headers, ...options } = {}) {
    return fetch(new URL(path, endpoint), {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      ...options,
      headers: { ...authentication, ...headers },
    });
  }

  async function requireSuccess(response, operation) {
    if (response.ok) return;
    await response.body?.cancel();
    throw new Error(`Supabase ${operation} returned HTTP ${response.status}.`);
  }

  async function snapshot() {
    const response = await request(`${STATE_PATH}&select=version,body`);
    await requireSuccess(response, 'read');
    const [row] = await response.json();
    if (!row || !Number.isSafeInteger(row.version) || !row.body?.runs) {
      throw new Error('Supabase snapshot is missing or malformed. Apply the AppFoundry migration.');
    }
    return row;
  }

  return {
    async read() {
      return (await snapshot()).body;
    },

    async transact(updater) {
      // An updater may run repeatedly when an API call and a worker race.
      for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
        const { version, body } = await snapshot();
        const before = JSON.stringify(body);
        const result = updateState(updater, body);
        const after = JSON.stringify(body);
        if (after === before) return result;
        const response = await request(`${STATE_PATH}&version=eq.${version}&select=version`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
          body: JSON.stringify({ version: version + 1, body }),
        });
        await requireSuccess(response, 'compare-and-swap');
        if ((await response.json()).length === 1) return result;
        if (attempt + 1 < CAS_ATTEMPTS) await delay(10 + Math.floor(Math.random() * 20 * (attempt + 1)));
      }
      throw new Error('Supabase state remained busy. Retry the request.');
    },

    async putArtifact(runId, id, bytes, mime) {
      validateArtifact(bytes, mime);
      const response = await request(`/storage/v1/object/${BUCKET}/${artifactKey(runId, id)}`, {
        method: 'POST',
        headers: { 'Content-Type': mime, 'x-upsert': 'true', 'Cache-Control': 'no-store' },
        body: bytes,
      });
      await requireSuccess(response, 'artifact upload');
      await response.body?.cancel();
    },

    async getArtifact(runId, id) {
      const response = await request(`/storage/v1/object/authenticated/${BUCKET}/${artifactKey(runId, id)}`);
      if (response.status === 400 || response.status === 404) {
        const error = await response.json().catch(() => null);
        if (response.status === 404 || String(error?.statusCode) === '404') return null;
        throw new Error('Supabase artifact download returned HTTP 400.');
      }
      await requireSuccess(response, 'artifact download');
      return {
        bytes: new Uint8Array(await response.arrayBuffer()),
        mime: response.headers.get('Content-Type') || 'application/octet-stream',
      };
    },
  };
}

export function createStore({
  home = process.env.APPFOUNDRY_HOME || join(homedir(), '.appfoundry'),
  url = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_SECRET_KEY,
} = {}) {
  if (Boolean(url) !== Boolean(key)) {
    throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY together.');
  }
  return url ? supabaseStore(url, key) : localStore(resolve(home));
}
