import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../lib/store.mjs';
import { lookupDesignReferences } from '../lib/design-references.mjs';
import { designQuery } from '../lib/design-intent.mjs';
import { createController } from '../lib/engine.mjs';
import { galleryPilot, galleryRequest } from '../lib/gallery-pilot.mjs';
import { deliveryCoverage, galleryMetrics } from '../lib/gallery-metrics.mjs';

test('both real pilot inputs preflight eight features, choose the Relaxed graph and share auth and private storage', async t => {
  const home = await mkdtemp(join(tmpdir(), 'af-gallery-inputs-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const controller = createController(createStore({ home, url: '', key: '' }));
  const runs = [];
  for (const market of ['tob', 'toc']) {
    const params = await galleryRequest(controller, market);
    const run = await controller.startFromSpec(params);
    assert.equal(run.market, market);
    assert.equal(run.workflow, 'relaxed');
    assert.equal(run.requirements.rows.length, 8);
    assert.equal(run.requirements.pending, 0);
    assert.equal(run.specification.digest, params.spec.approvedDigest);
    assert.equal(await deliveryCoverage(run), null);
    assert.equal(run.modulePlan.modules.every(m => m.cases.every(c => c.market === market)), true);
    runs.push(run);
  }
  assert.deepEqual(runs[0].models, runs[1].models);
  assert.deepEqual(runs[0].modulePlan.modules.map(m => m.id), ['auth', 'organization', 'billing', 'storage']);
  assert.deepEqual(runs[1].modulePlan.modules.map(m => m.id), ['auth', 'storage', 'social']);
  assert.ok(runs[0].requirements.rows.some(r => r.id === 'team-revoke'));
  assert.ok(runs[1].requirements.rows.some(r => r.id === 'person-block'));
  assert.throws(() => galleryPilot('auto'), /tob, toc or mixed/);
  assert.throws(() => galleryPilot('toc', 'latest'), /pinned/);
  assert.notEqual((await galleryRequest(controller, 'tob', { playwright: '1.65.2' })).spec.approvedDigest,
    runs[0].specification.digest);
});

test('mixed package pilot binds both sides of a context switch and keeps the approved scope on start', async t => {
  const home = await mkdtemp(join(tmpdir(), 'af-gallery-mixed-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const controller = createController(createStore({ home, url: '', key: '' }));
  const params = await galleryRequest(controller, 'mixed', { shareLinks: true });
  const run = await controller.startFromSpec(params);
  assert.equal(run.specification.digest, params.spec.approvedDigest);
  assert.deepEqual(run.requirements.ruleCoverage, { linked: 167, missing: 0, excluded: 0 });
  assert.ok(run.requirements.rows.every(r => r.ruleCoverage.linked['risk-shared-account'].length === 2));
  const link = run.modulePlan.modules.find(m => m.id === 'share-link');
  assert.deepEqual(link.cases.map(c => c.market), ['tob', 'toc']);
  assert.ok(link.reuse.server && link.reuse.parts.ui && link.reuse.parts.policy && link.reuse.parts.adapter);
  const other = await galleryRequest(controller, 'mixed');
  assert.notEqual(other.spec.approvedDigest, params.spec.approvedDigest);
  assert.ok(!other.spec.brief.flows.some(flow => flow.id.endsWith('-link')));
});

test('follow approvals do not send a consumer gallery to sales dashboards, while mixed audiences retain both', async () => {
  const { productMarkdown, brief } = galleryPilot('toc');
  const query = designQuery(productMarkdown, brief);
  const lookup = audiences => lookupDesignReferences({ query, surfaces: ['product'], explore: true, audiences });
  const consumer = await lookup(['toc', 'toc']);
  assert.equal(consumer.matchedBenchmarks.some(b => b.caseId === 'salesforce-sales-triage'), false);
  assert.equal(consumer.exploration.scope[0].name, '相册与私密分享');
  for (const tags of [['tob', 'toc'], ['tob'], [], ['auto']]) {
    assert.ok((await lookup(tags)).matchedBenchmarks.some(b => b.caseId === 'salesforce-sales-triage'));
  }
});

test('pilot metrics separate environment errors, failed application checks and design corrections', () => {
  const noCalls = galleryMetrics({ attempts: [], calls: [], usage: [] });
  assert.equal(noCalls.firstPass, null);
  assert.equal(noCalls.tokens.input_tokens, null);
  const attempts = [{ stage: 'design' }, { stage: 'verify', passed: false, infrastructure: true },
    { stage: 'verify', commandsPassed: true, passed: false }, { stage: 'verify', passed: true, commandsPassed: true }];
  const usage = [{ input_tokens: 30, output_tokens: 5, cached_input_tokens: 10 }, { images: 1 }];
  const calls = [{ pass: 'generation' }, { pass: 'repair' }];
  const incomplete = galleryMetrics({ attempts, calls, usage });
  assert.equal(incomplete.usageComplete, false);
  assert.equal(incomplete.correctionCalls, 1);
  assert.equal(incomplete.verificationAttempts, 2);
  assert.equal(incomplete.infrastructureFailures, 1);
  assert.equal(incomplete.firstCommandsPassed, true);
  assert.equal(incomplete.firstPass, false);
  usage.push({ input_tokens: 50, output_tokens: 8, cached_input_tokens: 45 });
  const result = galleryMetrics({ calls, usage, attempts: [attempts[1], attempts[3]] });
  assert.equal(result.firstAttemptPassed, false);
  assert.equal(result.firstPass, true);
  assert.equal(result.usageComplete, true);
  assert.equal(result.images, 1);
  assert.equal(result.assistedRepairs, 0);
  assert.equal(galleryMetrics({ calls, usage, attempts: [...attempts, { stage: 'debug' },
    { stage: 'debug', repairNote: 'Reproduced on Linux.' }] }).assistedRepairs, 1);
  assert.equal(galleryMetrics({ calls, usage, attempts: [...attempts, { stage: 'integration', start: '2026-12-13T01:00:00Z' }] }).usageComplete, false);
  assert.deepEqual(result.tokens, { input_tokens: 80, output_tokens: 13, cached_input_tokens: 55 });
});
