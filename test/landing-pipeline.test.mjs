import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catalog, loadReferenceImages, searchLandingReferences, selectedReferences } from '../lib/landing-library.mjs';
import { designFiles, landingCase, landingRoot, landingTargets, portableLandingMarkdown, qaPath, selectionPath, validateLandingPlan } from '../lib/landing-pipeline.mjs';
import { createCaptureDirectory, reviewLandingCaptures, writeLandingReport } from '../lib/landing-qa.mjs';

const run = { id: 'current', mode: 'incremental', protocolVersion: 8, platforms: ['web'] };
const page = { id: 'home', route: '/', surface: 'landing', platform: 'web' };
async function workspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-landing-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, landingRoot), { recursive: true });
  return cwd;
}

test('reference search covers product questions and keeps discovery directories out of synthesis', () => {
  assert.equal(searchLandingReferences('旅行')[0].id, 'fora-travel');
  assert.ok(searchLandingReferences('hardware').some(row => row.id === 'nothing'));
  assert.ok(searchLandingReferences('developer workflow').some(row => row.id === 'linear'));
  assert.ok(searchLandingReferences('sqrap').length > 0);
  assert.deepEqual(searchLandingReferences('nonexistent-xyz'), []);
  assert.throws(() => selectedReferences(['cursor', 'cursor']));
  assert.throws(() => selectedReferences(['cursor', 'landing-love']));
  assert.throws(() => selectedReferences(['subframe', 'nothing']));
  assert.equal(selectedReferences(['fora-travel', 'holcomb']).length, 2);
  assert.equal(new Set(catalog.cases.map(item => new URL(item.url).hostname)).size, catalog.cases.length);
  for (const entry of catalog.cases) {
    assert.ok(Object.keys(entry.images).every(view => /^[a-f0-9]{64}$/.test(entry.checksums[view])));
  }
});

test('an offline cache miss is actionable and never counts as a studied reference', async t => {
  const cwd = await workspace(t);
  await assert.rejects(loadReferenceImages(catalog.cases[0], { cache: cwd, online: false }), /Preload/);
});

test('only changed public Web pages on v8 acquire landing artifacts and executable cases', async t => {
  const catalog = { pages: [page, { ...page, id: 'app', surface: 'product' }], changedPageIds: ['app'] };
  assert.deepEqual(landingTargets(run, catalog), []);
  catalog.changedPageIds.push('home');
  assert.deepEqual(landingTargets(run, catalog), [page]);
  assert.deepEqual(landingTargets({ ...run, protocolVersion: 7 }, catalog), []);
  assert.deepEqual(landingTargets({ ...run, platforms: ['mobile'] }, catalog), []);
  assert.ok(landingCase({ id: 'x'.repeat(80) }).length <= 80);
  const cwd = await workspace(t);
  const selection = { runId: run.id, pages: ['home'], referenceIds: ['linear', 'subframe'] };
  await writeFile(join(cwd, selectionPath), JSON.stringify(selection));
  await assert.rejects(validateLandingPlan(cwd, run, [page]), /PRODUCT_BRIEF/);
  for (const file of designFiles) await writeFile(join(cwd, landingRoot, file), 'Current research');
  assert.equal((await validateLandingPlan(cwd, run, [page])).length, 7);
  await assert.rejects(validateLandingPlan(cwd, { ...run, id: 'later' }, [page]), /this run/);
});

test('fresh captures are required on a retry and missing or wrong-sized screenshots produce actionable QA blockers', async t => {
  const cwd = await workspace(t);
  const directory = await createCaptureDirectory(cwd);
  const old = await createCaptureDirectory(cwd);
  const prior = Buffer.alloc(48);
  for (const width of [1440, 1024, 390]) await writeFile(join(old, 'home-' + width + '.png'), prior);
  await writeFile(join(directory, 'home-390.png'), prior);
  const visual = await reviewLandingCaptures({ cwd }, [page], directory);
  assert.equal(visual.artifacts.length, 0);
  assert.equal(visual.findings.length, 3);
  assert.ok(visual.findings.every(issue => issue.criterionId === landingCase(page)));
  await writeLandingReport(cwd, { passed: false, testedCommit: 'test-checkpoint', recordedAt: 'now', evidence: [],
    review: { findings: visual.findings } }, visual, { review: { findings: [{ criterionId: landingCase(page), message: 'Earlier mobile layout finding' }] } });
  const report = await readFile(join(cwd, qaPath), 'utf8');
  assert.match(report, /Earlier mobile layout finding/);
  assert.match(report, /blocked/);
  assert.match(report, /390px/);
});

test('desktop citations remain usable after the generated repository moves', () => {
  const cwd = '/tmp/product';
  const report = '[Brief](/tmp/product/.appfoundry/landing/PRODUCT_BRIEF.md) · [UI](/tmp/product/app.ts:42) · [Source](https://example.com)';
  assert.equal(portableLandingMarkdown(report, cwd), '[Brief](PRODUCT_BRIEF.md) · [UI](../../app.ts#L42) · [Source](https://example.com)\n');
});
