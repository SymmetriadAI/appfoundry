import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createController } from '../lib/engine.mjs';
import { validateBrief } from '../lib/stage-validation.mjs';
import { createStore } from '../lib/store.mjs';
import { createWorker } from '../lib/worker.mjs';
import { attachPageReferences, flowReferences, pageReferences } from '../lib/spec-images.mjs';
import brief from '../protocol/brief-v2.example.json' with { type: 'json' };
import sources from '../protocol/brief-v2.sources.json' with { type: 'json' };

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const referenceImages = [{ name: 'cancel.png', sha256: createHash('sha256').update(image).digest('hex'), features: ['cancel-run'] }];
const probes = [{ source: 'prd-1', feature: 'cancel-run', steps: ['Open cancellation', 'Press Escape'],
  expected: 'The dialog closes and the run continues' }];
const request = { title: 'Console', platforms: ['web'], ...sources, brief, probes, referenceImages };

test('local specification preflight binds images and independent cases to approval', async () => {
  const controller = createController();
  const { digest, readyForReview } = await controller.assess_requirements(request);
  assert(readyForReview);
  for (const patch of [{ probes: [] }, { referenceImages: undefined },
    { probes: [{ ...probes[0], expected: 'The run stops' }] }]) {
    await assert.rejects(controller.startFromSpec({ ...request, spec: { ...request, ...patch, approvedDigest: digest } }), /approvedDigest/);
  }
  await assert.rejects(controller.assess_requirements({ ...request, probes: [{ ...probes[0], source: 'prd-99' }] }), /Invalid review link/);
  await assert.rejects(controller.assess_requirements({ ...request,
    referenceImages: [{ ...referenceImages[0], features: ['unspecified'] }] }), /Invalid reference image features/);
  for (const name of ['../file.png', 'a/b.jpg', 'cancel.js', 'CANCEL.png']) {
    await assert.rejects(controller.assess_requirements({ ...request,
      referenceImages: [...referenceImages, { ...referenceImages[0], name }] }), /Invalid|Duplicate/);
  }
  await assert.rejects(controller.assess_requirements({ ...request, productMarkdown: '界'.repeat(180000) }), /512 KiB/);
});

test('a real confirmed-spec checkpoint carries image bytes to design and detects later drift', async t => {
  const home = await mkdtemp(join(tmpdir(), 'af-input-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const { digest } = await controller.assess_requirements(request);
  const { id: runId } = await controller.startFromSpec({ ...request, spec: { ...request, approvedDigest: digest } });
  await writeFile(join(home, 'cancel.png'), image);
  let reached = false;
  const worker = createWorker(store, { home, referenceRoot: home, async executeStage({ cwd, run, stage }) {
    assert.equal(stage, 'design');
    assert.deepEqual(run.specification.probes, probes);
    assert.deepEqual(await validateBrief(cwd, run), brief);
    const refs = await flowReferences(cwd, run.specification.referenceImages, brief.flows[0]);
    assert.deepEqual(refs, [{ id: 'reference/cancel.png', preview: join(cwd, '.appfoundry/reference/cancel.png'), features: ['cancel-run'] }]);
    assert.deepEqual(await flowReferences(cwd, run.specification.referenceImages, { features: [] }), []);
    await writeFile(join(cwd, '.appfoundry/reference/cancel.png'), 'changed');
    await assert.rejects(validateBrief(cwd, run), /Changed reference image/);
    reached = true;
    throw new Error('Stop after inspecting the design handoff');
  } });
  await worker.tick();
  const result = await controller.get({ runId });
  assert(reached, JSON.stringify(result.error));
  assert(result.specification.commit);
  assert.equal(result.status, 'failed');
});

test('feature references follow changed pages across Web and mobile with an independent attachment budget per author', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-page-refs-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const folder = join(cwd, '.appfoundry/reference');
  await mkdir(folder, { recursive: true });
  const pages = ['queue', 'detail', 'phone'].map((id, index) => ({
    id, platform: index === 2 ? 'mobile' : 'web', flowIds: [index === 2 ? 'native' : 'photos'],
  }));
  const flows = [{ id: 'photos', platform: 'web', features: [
    { id: 'list', page: { id: 'queue' } }, { id: 'review', page: { id: 'detail' } },
  ] }, { id: 'native', platform: 'mobile', features: [{ id: 'camera' }] }];
  await writeFile(join(cwd, '.appfoundry/brief.json'), JSON.stringify({ flows }));
  const manifest = [];
  for (const [i, id] of [...Array(7).fill('list'), 'review', 'camera', 'review'].entries()) {
    const bytes = Buffer.concat([image, Buffer.from([i === 9 ? 7 : i])]);
    const name = 'shot-' + i + '.png';
    await writeFile(join(folder, name), bytes);
    manifest.push({ name, features: [id], sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  const run = { protocolVersion: 34, mode: 'incremental', specification: { referenceImages: manifest } };
  const all = await pageReferences(cwd, run, pages);
  const shared = attachPageReferences(all, 3);
  assert.equal(shared.images.length, 6);
  assert.deepEqual(shared.guidance.entries.slice(0, 3).map(ref => ref.name), ['shot-0.png', 'shot-7.png', 'shot-8.png']);
  const detail = attachPageReferences(all, 4, ['detail']);
  assert.deepEqual(detail.images, [join(folder, 'shot-7.png')]);
  assert.deepEqual(detail.guidance.entries[0].targets, [{ pageId: 'detail', features: ['review'] }]);
  assert.equal(detail.guidance.entries[0].attachment, 5);
  const native = await pageReferences(cwd, run, pages.slice(2));
  assert.deepEqual(native.map(ref => ref.name), ['shot-8.png']);
  assert.deepEqual(await pageReferences(cwd, { ...run, protocolVersion: 33 }, pages), []);
  await writeFile(join(folder, 'shot-8.png'), 'edited');
  await assert.rejects(pageReferences(cwd, run, pages), /Changed reference image/);
});
