import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createController } from '../lib/engine.mjs';
import { validateBrief } from '../lib/stage-validation.mjs';
import { createStore } from '../lib/store.mjs';
import { createWorker } from '../lib/worker.mjs';
import { flowReferences } from '../lib/spec-images.mjs';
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
