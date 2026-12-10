import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { githubInventory, sqrapDetail, sqrapInventory } from './reference-sources.mjs';
import {
  cardById,
  collectionStatus,
  digest,
  openReferences,
  removeCard,
  saveCard,
  setState,
  state,
  transaction,
} from './reference-store.mjs';

const day = 86_400_000;
const allowed = new Set(['api.github.com', 'raw.githubusercontent.com', 'www.sqrap.com']);
export async function sourceBytes(url, max = 8 * 1024 * 1024) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !allowed.has(parsed.host) || parsed.username || parsed.password)
    throw Error('Unexpected reference origin');
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(parsed, {
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: { 'User-Agent': 'AppFoundry-Reference-Library/1.0' },
    });
    if ([429, 502, 503, 504].includes(response.status) && attempt < 2) {
      await response.body?.cancel();
      const wait = Number(response.headers.get('retry-after') || 1);
      if (Number.isFinite(wait) && wait <= 15) {
        await delay(Math.max(1, wait) * 1000);
        continue;
      }
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(Error('HTTP ' + response.status + ' ' + url), { status: response.status });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > max) throw Error('Reference payload too large: ' + url);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
}
const io = {
  json: async (url) => JSON.parse((await sourceBytes(url)).toString()),
  text: async (url) => (await sourceBytes(url)).toString(),
  bytes: sourceBytes,
};
function checkCapture(bytes, url) {
  const path = new URL(url).pathname;
  const jpeg = path.endsWith('.jpg') && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  const webp =
    path.endsWith('.webp') &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP';
  if (bytes.length <= 100 || !(jpeg || webp)) throw Error('Invalid archived image ' + url);
}
export async function syncReferences({
  home,
  providers = ['awesome', 'designtaste', 'sqrap'],
  pages = 1,
  network = io,
  report = () => {},
} = {}) {
  const db = openReferences({ home, write: true }),
    owner = randomUUID();
  const counts = { added: 0, updated: 0, unchanged: 0, removed: 0, errors: [] };
  const lease = () => {
    if (state(db, 'writer')?.owner !== owner) throw Error('Reference sync lease lost');
    setState(db, 'writer', { owner, until: Date.now() + 5 * 60_000 });
  };
  try {
    transaction(db, () => {
      if (state(db, 'writer')?.until > Date.now()) throw Error('Another reference sync is active');
      setState(db, 'writer', { owner, until: Date.now() + 5 * 60_000 });
    });
    const harvest = async (item, force = false) => {
      const prior = db.prepare('SELECT fingerprint,checked FROM entries WHERE id=?').get(item.id);
      if (!force && prior?.fingerprint === item.fingerprint) {
        counts.unchanged++;
        return true;
      }
      try {
        let card;
        try {
          card = await item.load();
        } catch (e) {
          if ((e.status === 404 || e.status === 410) && item.id && item.detailRemovable) {
            lease();
            if (prior) {
              removeCard(db, item.id);
              counts.removed++;
            }
            return true;
          }
          throw e;
        }
        if (card.id !== item.id || !/^\d{4}-\d\d-\d\d$/.test(card.date) || !Object.keys(card.images).length)
          throw Error('Incomplete card ' + item.id);
        const blobs = new Map();
        for (const [view, url] of Object.entries(card.images)) {
          const expected = card.checksums[view];
          if (expected && db.prepare('SELECT 1 FROM media WHERE hash=?').get(expected)) continue;
          const bytes = await network.bytes(url, 16 * 1024 * 1024);
          checkCapture(bytes, url);
          const hash = digest(bytes);
          if (expected && expected !== hash) throw Error('Checksum mismatch ' + item.id + '/' + view);
          card.checksums[view] = hash;
          blobs.set(hash, bytes);
        }
        lease();
        counts[saveCard(db, card, item.fingerprint, blobs)]++;
        return true;
      } catch (error) {
        counts.errors.push({ id: item.id, message: error.message });
        return false;
      }
    };
    const harvestAll = async (items) => {
      let next = 0;
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          while (next < items.length) {
            const item = items[next++];
            await harvest(item, item.force);
          }
        }),
      );
    };
    for (const provider of providers) {
      try {
        lease();
        if (provider === 'sqrap') {
          const current = state(db, 'sqrap-page', 1);
          const front = await sqrapInventory(network, 1);
          let cursor = current > front.last ? 1 : current;
          const found = new Map(front.results.map((x) => [x.id, x]));
          for (let i = 0; i < pages; i++) {
            const batch = cursor === 1 ? front : await sqrapInventory(network, cursor);
            for (const x of batch.results) found.set(x.id, x);
            cursor = cursor >= batch.last ? 1 : cursor + 1;
            if (cursor === 1) break;
          }
          // Rotate through older detail URLs as well, so removals disappear even after dropping out of the feed.
          for (const old of db
            .prepare(
              'SELECT id,fingerprint FROM entries WHERE provider=? AND checked<? ORDER BY checked LIMIT 24',
            )
            .all(provider, Date.now() - 7 * day)) {
            const prior = cardById(db, old.id);
            const item = found.get(old.id) ?? {
              id: old.id,
              fingerprint: old.fingerprint,
              load: () => sqrapDetail(network, prior.source, old.id),
            };
            found.set(old.id, { ...item, force: true });
          }
          // Persist failures before moving the cursor; retry their detail URL on the next sync.
          const pending = state(db, 'sqrap-pending', []);
          for (const old of pending)
            if (!found.has(old.id))
              found.set(old.id, { ...old, load: () => sqrapDetail(network, old.source, old.id) });
          const before = counts.errors.length;
          await harvestAll([...found.values()].map((x) => ({ ...x, detailRemovable: true })));
          const failures = counts.errors
            .slice(before)
            .map((e) => found.get(e.id))
            .filter(Boolean)
            .map((x) => ({
              id: x.id,
              fingerprint: x.fingerprint,
              source: x.source ?? cardById(db, x.id)?.source,
            }))
            .filter((x) => x.source);
          transaction(db, () => {
            lease();
            setState(db, 'sqrap-page', cursor);
            setState(db, 'sqrap-pending', failures);
          });
        } else {
          const items = await githubInventory(provider, network);
          const ids = new Set(items.map((x) => x.id));
          if (ids.size !== items.length || !ids.size) throw Error('Invalid source inventory: ' + provider);
          await harvestAll(items);
          lease();
          for (const row of db.prepare('SELECT id FROM entries WHERE provider=?').all(provider)) {
            if (!ids.has(row.id)) {
              removeCard(db, row.id);
              counts.removed++;
            }
          }
        }
      } catch (error) {
        counts.errors.push({ id: provider, message: error.message });
      }
      report(provider, counts);
    }
    lease();
    setState(db, 'last-sync', { at: new Date().toISOString(), ...counts });
    return { ...counts, collection: collectionStatus(db) };
  } finally {
    transaction(db, () => {
      if (state(db, 'writer')?.owner === owner) db.prepare("DELETE FROM state WHERE key='writer'").run();
    });
    db.close();
  }
}
