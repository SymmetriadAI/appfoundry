import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { syncReferences } from '../lib/reference-sync.mjs';
import { cardById, collectionStatus, digest, openReferences, setState } from '../lib/reference-store.mjs';
import {
  findReferences,
  freezeReference,
  getReference,
  selectionFrom,
  shortlistReferences,
  studyImages,
  validFrozenReferences,
} from '../lib/reference-retrieval.mjs';
import { sqrapInventory } from '../lib/reference-sources.mjs';
const bytes = await readFile(new URL('../site/assets/landing-preview-en.webp', import.meta.url));
const sha = digest(bytes);
async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'reference-collection-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
function tasteRow(id) {
  return {
    id,
    name: id,
    url: 'https://' + id + '.example/',
    image: 'assets/' + id + '.webp',
    captureSha256: sha,
    capturedAt: '2026-12-03',
    category: 'Developer tools',
    theme: 'light',
    tags: ['workflow'],
    observation: 'A split hero illustrates the deployment workflow.',
    lesson: 'Place output beside the action.',
    description: 'Developer workflow',
    caution: 'Keep the example readable.',
  };
}
test('incremental harvest indexes observed design, deduplicates blobs, freezes history and survives a corrupt refresh', async (t) => {
  const home = await temp(t),
    materialized = await temp(t);
  let rows = [tasteRow('first'), tasteRow('second')],
    downloads = 0;
  const network = {
    json: async (url) => (url.includes('/commits/') ? { sha: '1'.repeat(40) } : structuredClone(rows)),
    bytes: async () => {
      downloads++;
      return bytes;
    },
  };
  const run = () => syncReferences({ home, providers: ['designtaste'], network });
  assert.equal((await run()).added, 2);
  const old = getReference('designtaste-first', { home });
  assert.equal(findReferences('开发者 工作流', { home }).length, 2);
  const warm = downloads;
  assert.equal((await run()).unchanged, 2);
  assert.equal(downloads, warm);
  rows[0].observation = 'A product timeline with revision history.';
  assert.equal((await run()).updated, 1);
  const updated = getReference(old.id, { home });
  assert.notEqual(updated.revision, old.revision);
  let db = openReferences({ home });
  assert.equal(cardById(db, old.id, old.revision).design.observation, old.design.observation);
  assert.equal(collectionStatus(db).media.items, 1);
  db.close();
  const image = (await studyImages(old, materialized, { home }))[0];
  assert.equal(digest(await readFile(image.file)), sha);
  rows[0].captureSha256 = '0'.repeat(64);
  assert.equal((await run()).errors.length, 1);
  assert.equal(getReference(old.id, { home }).revision, updated.revision);
  rows = [rows[1]];
  assert.equal((await run()).removed, 1);
  assert.equal(getReference(old.id, { home }), undefined);
  db = openReferences({ home });
  assert.equal(collectionStatus(db).media.items, 1);
  assert.equal(cardById(db, old.id, old.revision), undefined);
  db.close();
});
function feed(page, domain) {
  return (
    '2 designs, page ' +
    page +
    ' of 2.\n## Designs\n### 1. Test (' +
    domain +
    ')\n\n- Industry: SaaS\n- Source: https://' +
    domain +
    '/\n- Details: https://www.sqrap.com/designs/' +
    domain +
    '.md\n- Thumbnail (Home, desktop): https://www.sqrap.com/shots/test.webp\n'
  );
}
function detail(domain) {
  return (
    '# Test (' +
    domain +
    ') — Sqrap design\n- Source: https://' +
    domain +
    '/\n- Captured: 2026-12-03T06:27:11.979Z\n- Style: minimal\n## Design judge\n- A light hero.\n## Pages\n### Home — / (desktop)\n- Thumbnail: https://www.sqrap.com/shots/test.webp\n'
  );
}
test('page cursor survives failures, retry queue drains, and removed Sqrap records lose their media', async (t) => {
  const home = await temp(t);
  let unavailable = true,
    removed = false;
  const network = {
    text: async (url) => {
      if (url.endsWith('designs.md')) return feed(1, 'one.example');
      if (url.includes('page=2')) return feed(2, 'two.example');
      if (url.includes('one.example') && unavailable) throw Error('temporary');
      if (url.includes('one.example') && removed) throw Object.assign(Error('removed'), { status: 410 });
      return detail(url.includes('one.example') ? 'one.example' : 'two.example');
    },
    bytes: async () => bytes,
  };
  assert.equal((await sqrapInventory(network, 1)).results.length, 1);
  const run = () => syncReferences({ home, providers: ['sqrap'], network });
  assert.equal((await run()).errors.length, 1);
  unavailable = false;
  const retry = await run();
  assert.equal(retry.added, 2);
  assert.equal(retry.collection.nextSqrapPage, 1);
  const db = openReferences({ home, write: true });
  db.exec('UPDATE entries SET checked=0');
  db.close();
  removed = true;
  const result = await run();
  assert.equal(result.removed, 1);
  assert.equal(result.errors.length, 0);
  assert.equal(getReference('sqrap-one.example', { home }), undefined);
});
test('bounded shortlist and frozen evidence validate distinct sites and survive an offline machine', async (t) => {
  const home = await temp(t);
  const shortlist = shortlistReferences(['developer', '工作流'], { home });
  assert.ok(shortlist.length >= 3 && shortlist.length <= 11);
  const pair = shortlist.find((c) => c.images.mobile),
    other = shortlist.find((c) => c.id !== pair.id);
  const ids = [pair.id, other.id],
    frozen = [pair, other].map(freezeReference);
  assert.equal(validFrozenReferences(ids, frozen).length, 2);
  assert.throws(() => selectionFrom(ids, [pair, { ...other, url: pair.url }]));
  assert.throws(() => validFrozenReferences(ids, [frozen[0], { ...frozen[1], revision: 'invalid' }]));
  const db = openReferences({ home, write: true });
  setState(db, 'writer', { owner: 'another', until: Date.now() + 60000 });
  db.close();
  await assert.rejects(syncReferences({ home, providers: [] }), /already active|Another reference/);
});

test('story search returns the visible sequence, indexes its terminology, and expires a stale capture', async t => {
  const home = await temp(t);
  const { default: profiles } = await import('../docs/design-guidelines/landing-references/story-profiles.json', { with: { type: 'json' } });
  const { saveCard } = await import('../lib/reference-store.mjs');
  const image = 'https://raw.githubusercontent.com/example/project/main/desktop-full.jpg';
  const card = {
    id: 'linear', name: 'Linear', url: 'https://linear.app/', provider: 'awesome', style: 'Editorial',
    date: '2026-09-25', source: 'https://example.com', question: '', tags: ['saas'], images: {desktop: image},
    checksums: {desktop: profiles.linear.checksum}, design: { purpose: 'Issues' },
  };
  const db = openReferences({home, write:true});
  try {
    saveCard(db, card, 'current', new Map());
    const [story] = findReferences('产品演示 工作流', {home, story:true});
    assert.equal(story.id, 'linear');
    assert.equal(story.story.coverage, 'full');
    assert.ok(story.story.sections.every(s=>s.question && s.evidence && s.transition));
    saveCard(db, {...card, checksums:{desktop:'a'.repeat(64)}}, 'next', new Map());
    assert.deepEqual(findReferences('linear', {home, story:true}), []);
    assert.equal(getReference('linear', {home}).story, undefined);
  } finally { db.close(); }
});
