import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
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

function needsArchivedRun(state, { runId, requestId } = {}) {
  return state.hasHistory && (requestId || runId && !Object.hasOwn(state.runs, runId));
}

// Historical records are immutable. Expose the requested record while the updater checks
// idempotency or terminal state, without copying it back into the scheduler snapshot.
function updateWithHistory(updater, state, archived) {
  if (!archived || Object.hasOwn(state.runs, archived.id)) return updateState(updater, state);
  state.runs[archived.id] = archived;
  try { return updateState(updater, state); }
  finally { delete state.runs[archived.id]; }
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
      try {
        chmodSync(location, 0o600);
        // Simultaneous first opens can return SQLITE_BUSY immediately on the
        // WAL lock upgrade. Retry only setup, never a transaction callback.
        const deadline = Date.now() + 5000;
        for (let wait = 10; ; wait = Math.min(wait * 2, 100)) {
          try {
            db.exec('PRAGMA journal_mode = WAL');
            break;
          } catch (error) {
            // The low byte includes extended BUSY codes such as BUSY_RECOVERY.
            if ((error.errcode & 0xff) !== 5 || Date.now() >= deadline) throw error;
            await delay(wait);
          }
        }
        db.exec(`
          PRAGMA busy_timeout = 5000;
          CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL) STRICT;
          INSERT OR IGNORE INTO snapshot (id, body) VALUES (1, '${INITIAL}');
          CREATE TABLE IF NOT EXISTS run_history (
            id TEXT PRIMARY KEY, created_at TEXT NOT NULL, request_id TEXT UNIQUE, summary TEXT NOT NULL
          ) STRICT;
          CREATE INDEX IF NOT EXISTS run_history_order ON run_history(created_at DESC, id DESC);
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
          remove: db.prepare('DELETE FROM artifacts WHERE key = ?'),
          archive: db.prepare('INSERT OR IGNORE INTO run_history (id, created_at, request_id, summary) VALUES (?, ?, ?, ?)'),
          byRequest: db.prepare('SELECT summary FROM run_history WHERE request_id = ?'),
          byId: db.prepare('SELECT summary FROM run_history WHERE id = ?'),
          firstPage: db.prepare('SELECT summary FROM run_history ORDER BY created_at DESC, id DESC LIMIT ?'),
          nextPage: db.prepare('SELECT summary FROM run_history WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?'),
        };
      } catch (error) {
        db.close();
        throw error;
      }
    })().catch(error => { database = undefined; throw error; });
    return database;
  }

  function historyLookup(conn, { runId, requestId }) {
    const row = requestId ? conn.byRequest.get(requestId) : conn.byId.get(runId);
    return row && JSON.parse(row.summary);
  }
  return {
    async putHistory(summary) {
      const request = summary.startRequest ?? summary.specRequest;
      (await connect()).archive.run(summary.id, summary.createdAt, request?.id ?? null, JSON.stringify(summary));
    },
    async historyLookup(selector) { return historyLookup(await connect(), selector); },
    async historyPage(before, limit) {
      const conn = await connect();
      const rows = before ? conn.nextPage.all(before.createdAt, before.id, limit) : conn.firstPage.all(limit);
      return rows.map(row => JSON.parse(row.summary));
    },
    async read() {
      const { select } = await connect();
      return JSON.parse(select.get().body);
    },

    async transact(updater, selector) {
      const conn = await connect();
      const { db, select, update } = conn;
      db.exec('BEGIN IMMEDIATE');
      try {
        const { body } = select.get();
        const state = JSON.parse(body);
        const archived = needsArchivedRun(state, selector) ? historyLookup(conn, selector) : undefined;
        const result = updateWithHistory(updater, state, archived);
        const next = JSON.stringify(state);
        if (next !== body) update.run(next);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* Keep the original failure if SQLite already rolled back. */ }
        throw error;
      }
    },

    async deleteArtifact(runId, id) {
      (await connect()).remove.run(artifactKey(runId, id));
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

  async function historyRows(params) {
    const response = await request('/rest/v1/appfoundry_run_history?' + new URLSearchParams({ select: 'summary', ...params }));
    await requireSuccess(response, 'history query');
    return (await response.json()).map(row => row.summary);
  }
  async function historyLookup({ runId, requestId }) {
    const rows = await historyRows(requestId ? { request_id: 'eq.' + requestId } : { id: 'eq.' + runId });
    return rows[0];
  }
  return {
    historyLookup,
    async putHistory(summary) {
      const response = await request('/rest/v1/appfoundry_run_history?on_conflict=id', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates' },
        body: JSON.stringify({ id: summary.id, created_at: summary.createdAt,
          request_id: (summary.startRequest ?? summary.specRequest)?.id ?? null, summary }),
      });
      await requireSuccess(response, 'history insert (apply the history migration first)');
      await response.body?.cancel();
    },
    async historyPage(before, limit) {
      const params = { order: 'created_at.desc,id.desc', limit: String(limit) };
      if (before) {
        const at = JSON.stringify(before.createdAt);
        params.or = `(created_at.lt.${at},and(created_at.eq.${at},id.lt.${JSON.stringify(before.id)}))`;
      }
      return historyRows(params);
    },
    async read() {
      return (await snapshot()).body;
    },

    async transact(updater, selector) {
      // An updater may run repeatedly when an API call and a worker race.
      for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
        const { version, body } = await snapshot();
        const before = JSON.stringify(body);
        const archived = needsArchivedRun(body, selector) ? await historyLookup(selector) : undefined;
        const result = updateWithHistory(updater, body, archived);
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

    async deleteArtifact(runId, id) {
      const response = await request(`/storage/v1/object/${BUCKET}/${artifactKey(runId, id)}`, { method: 'DELETE' });
      if (response.status === 400) {
        const detail = await response.json().catch(() => null);
        if (String(detail?.statusCode) === '404') return;
      }
      if (response.status !== 404 && !response.ok) throw new Error(`Supabase artifact delete returned HTTP ${response.status}.`);
      if (!response.bodyUsed) await response.body?.cancel();
    },

    async putArtifact(runId, id, bytes, mime, signal) {
      validateArtifact(bytes, mime);
      const response = await request(`/storage/v1/object/${BUCKET}/${artifactKey(runId, id)}`, {
        method: 'POST',
        ...(signal && { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) }),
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
  const storage = url ? supabaseStore(url, key) : localStore(resolve(home));
  return {
    ...storage,
    async read({ compact = false, runId, activeOnly = false } = {}) {
      const state = await storage.read();
      if (state.hasHistory && !activeOnly) {
        if (runId) {
          if (!Object.hasOwn(state.runs, runId)) {
            const row = await storage.historyLookup({ runId });
            if (row) state.runs[row.id] = row;
          }
        } else {
          let before;
          for (;;) {
            const rows = await storage.historyPage(before, 250);
            for (const row of rows) state.runs[row.id] ??= row;
            if (rows.length < 250) break;
            before = rows.at(-1);
          }
        }
      }
      if (compact) return state;
      const runs = runId ? [state.runs[runId]] : Object.values(state.runs);
      for (const run of runs) {
        if (!run?.archive) continue;
        const chunks = [];
        for (let i = 0; i < run.archive.parts; i++) {
          const stored = await storage.getArtifact(run.id, `history-${run.archive.digest}-${i}`);
          if (!stored) throw new Error('Archived run data is unavailable.');
          chunks.push(stored.bytes);
        }
        const bytes = Buffer.concat(chunks);
        if (createHash('sha256').update(bytes).digest('hex') !== run.archive.digest) throw new Error('Archived run checksum mismatch.');
        state.runs[run.id] = JSON.parse(gunzipSync(bytes).toString('utf8'));
      }
      return state;
    },
    async archiveFinished(run) {
      if (run.archive || !['completed', 'cancelled'].includes(run.status)) return;
      const bytes = gzipSync(JSON.stringify(run));
      const digest = createHash('sha256').update(bytes).digest('hex');
      const parts = Math.ceil(bytes.length / MAX_ARTIFACT_BYTES);
      for (let index = 0; index < parts; index++) {
        await storage.putArtifact(run.id, `history-${digest}-${index}`,
          bytes.subarray(index * MAX_ARTIFACT_BYTES, (index + 1) * MAX_ARTIFACT_BYTES), 'application/octet-stream');
      }
      const fields = ['id', 'title', 'mode', 'platforms', 'status', 'createdAt', 'updatedAt', 'currentStage', 'repoPath', 'workflow', 'startRequest', 'specRequest'];
      const summary = Object.fromEntries(fields.filter(key => key in run).map(key => [key, run[key]]));
      await storage.putHistory({ ...summary, archive: { digest, parts } });
      // A failed eviction can retry safely. Reads prefer the active row during the overlap.
      await storage.transact(state => {
        const current = state.runs[run.id];
        if (!current || current.archive || current.status !== run.status || current.updatedAt !== run.updatedAt) return;
        delete state.runs[run.id];
        state.hasHistory = true;
      });
    },
  };
}
