import { writeFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { catalog, loadReferenceImages, searchLandingReferences } from './landing-library.mjs';
import { cardById, digest, openReferences, searchCards, siteDomain } from './reference-store.mjs';

function withLibrary(read, fallback, options) {
  const db = openReferences(options);
  if (!db) return fallback();
  try {
    return db.prepare('SELECT 1 FROM entries LIMIT 1').get() ? read(db) : fallback();
  } finally {
    db.close();
  }
}
export function findReferences(query, { limit = 12, provider = '', paired = false, story = false, home } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('limit must be 1–100');
  return withLibrary(
    (db) => searchCards(db, query, { limit, provider, paired, story }),
    () => story ? [] :
      searchLandingReferences(query)
        .filter(
          (e) => (!provider || e.provider === provider) && (!paired || (e.images.desktop && e.images.mobile)),
        )
        .slice(0, limit),
    { home },
  );
}
export function getReference(id, { home } = {}) {
  return withLibrary(
    (db) => cardById(db, id),
    () => catalog.cases.find((e) => e.id === id),
    { home },
  );
}
export function shortlistReferences(queries, {includeStories = false, ...options} = {}) {
  const groups = queries
    .filter((value) => typeof value === 'string' && value.trim())
    .slice(0, 6)
    .map((query) => findReferences(query, { ...options, limit: 10 }));
  const result = [],
    seen = new Set();
  const push = (card) => {
    const key = siteDomain(card.url);
    if (!seen.has(key)) {
      result.push(card);
      seen.add(key);
    }
  };
  if (includeStories) {
    const contextual = findReferences(queries.join(' '), { ...options, story: true, limit: 3 });
    if (!contextual.some(card => card.story.coverage === 'full')) {
      const full = findReferences('', { ...options, story: true, paired: true, limit: 1 })[0];
      if (full) push(full);
    }
    for (const card of contextual) push(card);
  }
  for (let index = 0; index < 10 && result.length < 10; index++) {
    for (const group of groups) if (group[index] && result.length < 10) push(group[index]);
  }
  if (!result.some((card) => card.images.desktop && card.images.mobile)) {
    const pairs = findReferences(queries.join(' '), { ...options, paired: true, limit: 3 });
    const pair = pairs[0] ?? findReferences('', { ...options, paired: true, limit: 1 })[0];
    if (pair) {
      const duplicate = result.findIndex((card) => siteDomain(card.url) === siteDomain(pair.url));
      if (duplicate >= 0) {
        result.splice(duplicate, 1);
        seen.delete(siteDomain(pair.url));
      }
      push(pair);
    }
  }
  if (result.length < 3)
    for (const card of findReferences('', { ...options, limit: 6 })) {
      push(card);
      if (result.length >= 3) break;
    }
  return result;
}
export function selectionFrom(ids, candidates) {
  if (!Array.isArray(ids) || ![2, 3].includes(ids.length) || new Set(ids).size !== ids.length)
    throw Error('Select 2–3 distinct references');
  const entries = ids.map((id) => candidates.find((c) => c.id === id));
  if (
    entries.some((e) => !e) ||
    new Set(entries.map((e) => siteDomain(e.url))).size !== ids.length ||
    !entries.some((e) => e.images.desktop && e.images.mobile)
  )
    throw Error('Select shortlisted, distinct websites including desktop and mobile evidence');
  return entries;
}
export function freezeReference(card) {
  return {
    id: card.id,
    url: card.url,
    source: card.source,
    date: card.date,
    revision: card.revision ?? digest(JSON.stringify(card)),
    images: card.images,
    checksums: card.checksums,
    ...(card.story && { storyChecksum: digest(JSON.stringify(card.story)) }),
  };
}
export function validFrozenReferences(ids, cards) {
  if (
    !Array.isArray(cards) ||
    cards.length !== ids.length ||
    cards.some(
      (c) =>
        !c ||
        !/^[a-f0-9]{64}$/.test(c.revision) ||
        !c.source ||
        !c.date ||
        !Object.keys(c.images ?? {}).length ||
        Object.keys(c.images).some(
          (v) => !/^https:\/\//.test(c.images[v]) || !/^[a-f0-9]{64}$/.test(c.checksums?.[v]),
        ),
    )
  )
    throw Error('Invalid frozen landing references');
  return selectionFrom(ids, cards);
}
export async function studyImages(card, dir, { signal, home } = {}) {
  if (!card.revision) return loadReferenceImages(card, { signal });
  const db = openReferences({ home });
  try {
    if (!db || !cardById(db, card.id, card.revision))
      throw Error('Selected archive revision is unavailable: ' + card.id);
    const shots = [];
    for (const [view, source] of Object.entries(card.images)) {
      signal?.throwIfAborted();
      const hash = card.checksums[view],
        blob = db.prepare('SELECT data FROM media WHERE hash=?').get(hash);
      if (!blob || digest(blob.data) !== hash)
        throw Error('Unavailable archive image: ' + card.id + '/' + view);
      const file = join(dir, hash + extname(new URL(source).pathname));
      await writeFile(file, blob.data, { mode: 0o600 });
      shots.push({ file, view, source });
    }
    return shots;
  } finally {
    db?.close();
  }
}
