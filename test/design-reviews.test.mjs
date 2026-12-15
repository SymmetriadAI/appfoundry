import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dispatchControl } from '../lib/control.mjs';
import { createController } from '../lib/engine.mjs';
import { createStore } from '../lib/store.mjs';
import designReviewContent from '../lib/design-review-content.cjs';
import { designSelection } from '../lib/design-reviews.mjs';
import { optionalDesignGuidance, loadSelectedDesignReferences, lookupDesignReferences } from '../lib/design-references.mjs';
import library from '../docs/design-guidelines/reference-library.json' with { type: 'json' };
import styles from '../docs/design-guidelines/style-library/catalog.json' with { type: 'json' };
import tasks from '../web/src/design-library/tasks.en.json' with { type: 'json' };

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-review-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const reopen = () => createStore({ home, url: '', key: '' });
  const store = reopen();
  const api = createController(store);
  const catalog = designReviewContent().version;
  const read = () => dispatchControl(createController(reopen()), { action: 'design_reviews', catalog });
  const write = (expectedRevision, update) => dispatchControl(api, { action: 'review_design', catalog, expectedRevision, ...update });
  return { store, api, read, write };
}

const pick = (id, status = 'approved', note = '') => ({ id, status, note });
const dates = 'airbnb-stays-dates';
const pixel = 'pixel-art-retro-arcade';

test('the review queue contains traceable, unique, bilingual checks for every task and method', () => {
  const checks = styles.map(item => item.reviewCheck);
  for (const brand of library.benchmarks) {
    for (const item of brand.cases) {
      assert.equal(new URL(item.sourceUrl ?? brand.url).protocol, 'https:', item.id);
      checks.push({ zh: item.reviewCheck, en: tasks[item.id].reviewCheck });
    }
  }
  const { hashes } = designReviewContent();
  assert.equal(hashes.size, checks.length);
  for (const locale of ['zh', 'en']) {
    const questions = checks.map(item => item[locale].trim());
    assert.ok(questions.every(Boolean));
    assert.equal(new Set(questions).size, questions.length);
  }
});

test('review writes survive restart, reject invalid input and conflicting edits, and can be reversed', async t => {
  const { read, write } = await setup(t);
  assert.deepEqual(await read(), { revision: 0, mode: 'prefer', items: {} });
  for (const update of [pick('__proto__'), pick('../unknown'), pick(pixel, 'yes'), pick(pixel, 'approved', 'a'.repeat(241)),
    { mode: 'any' }, { ...pick(pixel), mode: 'only' }, { ...pick(pixel), expectedRevision: null }]) {
    await assert.rejects(write(0, update), { status: 400 });
  }
  await assert.rejects(write(0, { ...pick(pixel), catalog: 'obsolete-build' }), { status: 409 });
  const results = await Promise.allSettled([write(0, pick(pixel, 'approved', '  保留  ')), write(0, pick(dates, 'excluded'))]);
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
  assert.equal(results.find(row => row.status === 'rejected').reason.status, 409);
  const saved = await read();
  assert.equal(saved.revision, 1);
  const [id] = Object.keys(saved.items);
  assert.equal(saved.items[id].note, id === pixel ? '保留' : '');
  assert.ok(Number.isFinite(Date.parse(saved.items[id].updatedAt)));
  assert.equal(saved.items[id].hash, undefined);
  await write(1, pick(id, 'pending'));
  assert.deepEqual(await read(), { revision: 2, mode: 'prefer', items: {} });
});

test('approved items break ties without authorizing irrelevant tasks, exclusions apply before the cutoff', async t => {
  const { store, write } = await setup(t);
  await write(0, pick(dates));
  await write(1, pick('glassmorphism'));
  const current = async () => designSelection((await store.read()).designReviews);
  const lookup = async query => lookupDesignReferences({ query, surfaces: ['product'], selection: await current(), limit: 1 });
  assert.equal((await lookup('酒店')).matchedBenchmarks[0].caseId, dates);
  assert.equal((await lookup('酒店筛选 房源')).matchedBenchmarks[0].caseId, 'airbnb-stays-compare');
  assert.deepEqual((await lookup('离线观鸟手册')).matchedBenchmarks, []);
  assert.equal((await lookup('瑞士网格和毛玻璃')).methods[0].id, 'glassmorphism');
  await write(2, pick(dates, 'excluded'));
  await write(3, pick('glassmorphism', 'excluded'));
  assert.deepEqual((await lookup('酒店房态日历')).matchedBenchmarks, []);
  const candidate = await optionalDesignGuidance('瑞士网格和毛玻璃', 'build', { selection: await current() });
  assert.deepEqual(candidate.styleIds, ['swiss']);
  assert.equal(candidate.images.length, 1);
  const selected = await loadSelectedDesignReferences({ meta: { styleId: 'glassmorphism', referenceIds: ['swiss'] } },
    [{ surface: 'product' }], { selection: await current(), includeImages: true });
  assert.deepEqual(selected.imageIds, ['swiss']);
  assert.equal(selected.context.style.id, 'swiss');
});

test('only-approved is per instance and per new request, consistent across retries, passes and confirmed starts', async t => {
  const { store, api, write } = await setup(t);
  const idea = '像素手账，入住日期，酒店房态日历，弹窗';
  const params = { idea, title: '旅途手账', platforms: ['web'], requestId: randomUUID() };
  await write(0, { mode: 'only' });
  const empty = await api.start(params);
  await write(1, pick(dates, 'approved', 'internal-note-123'));
  await write(2, pick(pixel));
  assert.equal((await api.start(params)).id, empty.id);
  const run = await api.startFromSpec({ title: params.title, platforms: ['web'], spec: { productMarkdown: idea, brief: {
    version: 1, audiences: [{ id: 'guest', name: '旅客', needs: ['订房'] }],
    flows: [{ id: 'book', platform: 'web', audienceId: 'guest', trigger: '日期', steps: ['选择日期'], success: '确认', edgeCases: ['无房'] }],
  } } });
  await write(3, pick(pixel, 'excluded'));
  const { runs } = await store.read();
  const selection = runs[run.id].designSelection;
  assert.equal(selection.revision, 3);
  assert.equal(run.designSelection, undefined);
  assert.doesNotMatch(JSON.stringify(runs), /internal-note-123/);
  const dropped = await optionalDesignGuidance(idea, 'build', { selection: runs[empty.id].designSelection });
  assert.deepEqual([...dropped.benchmarks, ...dropped.methods, ...dropped.patterns, ...dropped.images], []);
  assert.ok(dropped.skills.length);
  const lookup = await lookupDesignReferences({ query: idea, selection, surfaces: ['product'] });
  assert.equal(lookup.directories, undefined);
  assert.deepEqual(lookup.matchedBenchmarks.map(row => row.caseId), [dates]);
  assert.deepEqual(lookup.methods.map(row => row.id), [pixel]);
  const draft = await optionalDesignGuidance(idea, 'build', { selection });
  assert.deepEqual(draft.styleIds, [pixel]);
  assert.ok(draft.benchmarks[0].reviewCheck && draft.methods[0].reviewCheck);
  assert.deepEqual(draft.patterns, []);
  const later = await loadSelectedDesignReferences({
    meta: { referenceIds: [pixel, 'modern-saas', 'spring-motion'] }, motion: { patterns: ['overlay-enter-exit'] },
  }, [{ surface: 'product', layoutArchetype: 'dashboard' }], { selection, includeImages: true });
  assert.deepEqual(later.imageIds, [pixel]);
  assert.equal(later.context.motion, undefined);
  assert.deepEqual(later.context.motionRecipes, []);
  assert.deepEqual(later.context.layouts, []);
  const off = await optionalDesignGuidance(idea + '，不使用素材库', 'build', { selection });
  assert.deepEqual([...off.images, ...off.benchmarks, ...off.patterns, ...off.methods], []);
});

test('edited examples need fresh approval and exclusions survive a content update', async t => {
  const { store, read, write } = await setup(t);
  await write(0, pick(pixel, 'approved', 'check-again'));
  await write(1, pick(dates, 'excluded'));
  await write(2, { mode: 'only' });
  await store.transact(state => {
    for (const row of Object.values(state.designReviews.items)) row.hash = 'earlier-content';
  });
  const { items } = await read();
  assert.equal(items[pixel].status, 'pending');
  assert.equal(items[pixel].note, 'check-again');
  assert.equal(items[dates].status, 'excluded');
  assert.ok(items[pixel].changed && items[dates].changed);
  const selection = designSelection((await store.read()).designReviews);
  const current = await optionalDesignGuidance('像素手账，酒店房态日历', 'build', { selection });
  assert.deepEqual([...current.images, ...current.benchmarks], []);
  const refreshed = await write(3, pick(pixel));
  assert.equal(refreshed.items[pixel].status, 'approved');
  assert.equal(refreshed.items[pixel].changed, undefined);
});
