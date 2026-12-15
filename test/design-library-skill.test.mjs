import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { libraryAccess, prepareLibrarySkill } from '../lib/design-library-skill.mjs';
import { queryDesignLibrary } from '../lib/design-references.mjs';

const run = { protocolVersion: 19 };
const terms = ['product', '销售线索 跟进'];

test('library query is optional, respects exclusions, and has no hidden fallback', async () => {
  assert.ok(libraryAccess(run, 'CRM'));
  assert.equal(libraryAccess(run, '不使用参考库'), undefined);
  assert.equal(libraryAccess(run, 'CRM', true), undefined);
  const restricted = { selection: { mode: 'only', approved: {}, excluded: [] } };
  assert.deepEqual(await queryDesignLibrary(terms, restricted), { cases: [], methods: [] });
  await assert.rejects(queryDesignLibrary(['../product', 'a']), /Expected product/);
  const cases = await queryDesignLibrary(terms, { selection: { mode: 'prefer', approved: {}, excluded: ['salesforce-sales-triage'] } });
  assert.ok(!cases.cases.some(item => item.caseId === 'salesforce-sales-triage'));
});

async function checkViewport({ preview, view, surface, caseId, detail }, top = 0) {
  const source = join(import.meta.dirname, '../docs/design-guidelines/case-images', surface, caseId + '.webp');
  const image = sharp(source);
  const { width } = await image.metadata();
  const height = Math.round(width * 900 / 1440);
  assert.equal(view, 'first-viewport');
  const expected = await image.extract({ left: 0, top, width, height }).raw().toBuffer();
  const actual = await sharp(top ? detail : preview).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([actual.info.width, actual.info.height], [width, height]);
  assert.ok(actual.data.equals(expected), caseId + ' must preserve the exact pixels at ' + top);
}

test('worker crops scrolling captures once and leaves single views and phone screenshots intact', async () => {
  const search = async (surface, query) => (await queryDesignLibrary([surface, query])).cases[0];
  const [first, repeat] = await Promise.all([search('product', '微信读书'), search('product', '微信读书')]);
  assert.equal(first.preview, repeat.preview);
  await checkViewport(first);
  await checkViewport(first, 850);
  await checkViewport(await search('landing', 'Figma'));
  for (const sample of [await search('landing', '小宇宙'), await search('product', '手账'), await search('product', '酒店订房日历')]) {
    assert.ok(sample.preview.endsWith(join('case-images', sample.surface, sample.caseId + '.webp')));
    assert.equal(sample.view, undefined);
  }
});

test('the issued offline skill works from a different checkout and returns real local samples', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'appfoundry query-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const prompt = await prepareLibrarySkill(scratch, libraryAccess(run, '完全静态'));
  assert.doesNotMatch(prompt, /salesforce|data-dense/);
  const call = args => JSON.parse(execFileSync(process.execPath, [join(scratch, 'query.mjs'), ...args], { cwd: tmpdir() }));
  const { cases, methods } = call(terms);
  assert.equal(cases[0].caseId, 'salesforce-sales-triage');
  assert.equal(cases[0].motionNotes, undefined);
  assert.ok((await stat(cases[0].preview)).size > 0);
  assert.ok((await stat(methods[0].preview)).size > 0);
  assert.equal(call(['any', methods[0].id]).methods[0].id, methods[0].id);
  const [landing] = call(['landing', 'Codex']).cases;
  assert.ok(landing.preview.startsWith(join(await realpath(scratch), 'viewport-')));
  await checkViewport(landing);
  await checkViewport(landing, 1065);
});
