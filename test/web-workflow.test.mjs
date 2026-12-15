import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createController } from '../lib/engine.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import { executeStage } from '../lib/stages.mjs';
import { createStore } from '../lib/store.mjs';
import { createWorker } from '../lib/worker.mjs';
import { compileWebTasks } from '../lib/web-task-plan.mjs';
import { buildTrials, planTrials } from '../lib/web-trials.mjs';
import { approvalTrial } from '../test-support/approval-trial.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

const idea = 'Approve a photo once on this device and allow retry if local storage fails.';
const productMarkdown = 'Editors approve a single pending photo at a time, keeping the rest unchanged.';
const request = { idea, productMarkdown, platforms: ['web'], mode: 'new',
  brief: { version: 2, audiences: [{ id: 'editor', name: 'Editor', market: 'tob', needs: ['Approve a photo'] }],
    flows: [{ id: 'approve', platform: 'web', audienceId: 'editor', trigger: 'Open the queue',
      steps: ['Approve a pending photo'], success: 'Only the selected photo is approved',
      edgeCases: ['Local storage unavailable'], features: [{ id: 'approve-photo', title: 'Approve a photo',
        kind: 'action', needs: [1], steps: [1], edges: [1], expected: 'One fewer pending photo',
        page: { id: 'queue', route: '/', states: ['default', 'approved', 'error'] },
        decisions: { duplicates: { source: 'confirmed', value: 'Approve a photo once' },
          failure: { source: 'confirmed', value: 'Allow retry if local storage fails' } } }] }],
    assurance: { version: 1,
      links: [{ source: 'idea-1', targets: ['approve-photo.duplicates', 'approve-photo.failure'] },
        { source: 'prd-1', targets: ['approve-photo'] }],
      rules: [{ feature: 'approve-photo', entity: 'photo', access: { editor: 'allow' }, effects: { photo: 'write' },
        facts: { pending: 1, feedback: 'approved' },
        exceptions: [{ edge: 1, expected: 'Show storage error and allow retry', facts: { pending: 2, feedback: 'error' } }] }],
    } } };

test('a retained keyed task keeps its original trial and historical permissions independently of the delta', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-retained-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const { catalog, proposal } = approvalTrial();
  proposal.route = catalog.pages[0].route = '/';
  const run = { id: 'accepted', mode: 'new', protocolVersion: 33, platforms: ['web'] };
  const plan = compileWebTasks(run, request.brief, productMarkdown, catalog);
  const { trials } = buildTrials(plan, catalog, [proposal]);
  const delta = { ...request.brief, changedFlowIds: [], assurance: undefined };
  const retained = compileWebTasks({ ...run, id: 'next', mode: 'incremental' }, delta, 'Other work', catalog, { plan, trials });
  assert.equal(retained.contracts[0].fromRun, run.id);
  assert.deepEqual(retained.contracts[0].sources, []);
  assert.deepEqual(retained.resources, plan.resources);
  const repeated = await planTrials({ cwd, plan: retained, catalog, previous: trials, callModel: () => assert.fail('Replanned') });
  assert.deepEqual(repeated.trials, trials);
  assert.throws(() => buildTrials(retained, catalog, [{ ...proposal, setup: 'Only one record' }]), /retained trial/);
  assert.throws(() => buildTrials(retained, catalog, []), /exactly one/);
  assert.throws(() => compileWebTasks({ ...run, mode: 'incremental' }, delta, 'Other work', catalog,
    { plan, trials: [{ ...trials[0], actor: 'viewer' }] }), /switch actors/);
});

test('worker retry restores only approved-scope source and produces fresh browser evidence before approval',
  { skip: chromiumUnavailable || process.platform === 'win32', timeout: 60000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), 'af-draft-retry-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const cli = join(home, 'photo-cli');
    const support = fileURLToPath(new URL('../test-support/photo-approval/', import.meta.url));
    await writeFile(cli, '#!/usr/bin/env node\nrequire(' + JSON.stringify(join(support, 'worker.cjs')) + ');', { mode: 0o700 });
    const store = createStore({ home, url: '', key: '' });
    const controller = createController(store);
    const reference = await readFile(new URL('../site/workbench/logo.png', import.meta.url));
    await writeFile(join(home, 'pending.png'), reference);
    const referenceImages = [{ name: 'pending.png', features: ['approve-photo'],
      sha256: createHash('sha256').update(reference).digest('hex') }];
    const assessment = await controller.assess_requirements({ ...request, referenceImages });
    const { id: runId } = await controller.startFromSpec({
      title: 'Recover photo approval', mode: 'new', platforms: request.platforms, idea, reviewGates: ['prototype'],
      spec: { productMarkdown, brief: request.brief, referenceImages, approvedDigest: assessment.digest },
    });
    const worker = createWorker(store, { home, referenceRoot: home, executeStage: async ctx => {
      if (ctx.stage === 'prototype') {
        const dir = join(ctx.cwd, '.appfoundry/prototype');
        await mkdir(dir);
        await writeFile(join(dir, '_styles.css'), 'main{display:none}');
        await writeFile(join(dir, '_components.jsx'), 'export const Name = ({children}) => <strong>{children}</strong>');
        await writeFile(join(dir, 'queue.jsx'), await readFile(join(support, 'queue.jsx')));
        await writeFile(join(dir, 'images.json'), 'invalid');
        await writeFile(join(ctx.cwd, '.appfoundry/visual-review.json'), 'invalid');
        throw Error('approve failed at operation step 2');
      }
      return executeStage({ ...ctx, cli });
    } });
    for (let i = 0; i < 3; i++) assert.ok(await worker.tick());
    const failed = await controller.get({ runId });
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error, 'approve failed at operation step 2');
    const drafts = async () => (await readdir(home)).filter(name => name.startsWith('prototype-draft-'));
    const files = await drafts();
    assert.equal(files.length, 1);
    assert.equal((await stat(join(home, files[0]))).mode & 0o777, 0o600);
    await controller.retry({ runId });
    const resumed = createWorker(store, { home, referenceRoot: home, executeStage: async ctx => {
      assert.equal(ctx.prototypeDraft, failed.error);
      assert.match(await readFile(join(ctx.cwd, '.appfoundry/prototype/_components.jsx'), 'utf8'), /export const Name/);
      return executeStage({ ...ctx, cli });
    } });
    assert.ok(await resumed.tick());
    const ready = await controller.get({ runId });
    assert.equal(ready.status, 'waiting', ready.error);
    assert.equal(ready.prototypeReview.attempt, 2);
    assert.equal(ready.webTasks.comparisons[0].sheets.length, 6);
    assert.ok(ready.artifacts.some(item => item.path.endsWith('visual-review.json')));
    assert.deepEqual(await drafts(), []);
  });

test('a real browser rejects a positional approval through the complete worker and verifies the repaired shipment',
  { skip: chromiumUnavailable || process.platform === 'win32', timeout: 150000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), 'af-photo-approval-'));
    const original = process.env.APPFOUNDRY_CHECK_RUNNER;
    t.after(async () => {
      if (original === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER;
      else process.env.APPFOUNDRY_CHECK_RUNNER = original;
      await rm(home, { recursive: true, force: true });
    });
    process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
    const cli = join(home, 'photo-cli');
    const workerScript = fileURLToPath(new URL('../test-support/photo-approval/worker.cjs', import.meta.url));
    await writeFile(cli, '#!/usr/bin/env node\nrequire(' + JSON.stringify(workerScript) + ');', { mode: 0o700 });
    const store = createStore({ home, url: '', key: '' });
    const controller = createController(store);
    const worker = createWorker(store, { home, executeStage: ctx => executeStage({ ...ctx, cli }) });
    const assessment = await controller.assess_requirements(request);
    assert.ok(assessment.readyForReview);
    const { id: runId } = await controller.startFromSpec({
      title: 'Photo approval', mode: 'new', platforms: request.platforms, idea, reviewGates: ['prototype'],
      spec: { productMarkdown, brief: request.brief, approvedDigest: assessment.digest },
    });
    const stages = [];
    const results = [];
    let run;
    for (let count = 0; count < 16; count++) {
      assert.ok(await worker.tick());
      run = await controller.get({ runId });
      stages.push(run.currentStage);
      const failures = run.verification?.evidence.filter(item => !item.passed);
      assert.notEqual(run.status, 'failed', run.currentStage + ' ' + run.error + ' ' + JSON.stringify(failures));
      if (run.status === 'completed') break;
      if (run.status === 'waiting') {
        assert.equal(run.currentStage, 'prototype');
        assert.equal(run.webTasks.prototypeAttempt, 1);
        const [decision] = run.webTasks.comparisons;
        assert.equal(run.protocolVersion, 34);
        assert.equal(run.webTasks.tasks[0].market, 'tob');
        assert.equal(run.webTasks.tasks[0].exploration, 'interaction');
        assert.equal(decision.signature, 'first crop marks');
        assert.equal(decision.totals.first.score, 4);
        assert.ok(!run.artifacts.some(item => /visual-[abc]-(desktop|narrow)/.test(item.path)));
        assert.equal(decision.sheets.length, 6);
        assert.ok(decision.sheets.every(s => run.artifacts.some(file => file.path === s.path && !file.draft)));
        await controller.review_prototype({ runId, expectedAttempt: 1, decision: 'approve' });
      }
      if (run.currentStage === 'debug') {
        if (run.verification.review) {
          assert.equal(failures.length, 0);
          assert.equal(run.verification.review.findings[0].kind, 'ui');
          assert.equal(run.verification.review.findings[0].criterionId, 'photo-ui');
          results.push(run.verification.webRevision.product);
          continue;
        }
        assert.equal(failures.length, 1, JSON.stringify(failures));
        assert.equal(failures[0].kind, 'web-task');
        assert.deepEqual(failures[0].tasks, [1440, 390].map(width =>
          ({ id: 'approve', width, passed: false, phase: 'records' })));
        results.push(run.verification.webRevision.product);
      }
    }
    assert.equal(run.status, 'completed', stages.join(' / '));
    assert.equal(run.repairCount, 2);
    assert.equal(run.stages.backend.status, 'skipped');
    assert.deepEqual(run.webTasks.trialIds, ['approve']);
    assert.deepEqual(run.webTasks.repair.affected.taskIds, ['approve']);
    assert.equal(run.webTasks.repair.attempts.length, 1);
    assert.equal(run.webTasks.repair.attempts[0].complete, true);
    assert.equal(run.webTasks.repair.affected.scenarioIds.length, 2);
    assert.deepEqual(run.webTasks.repair.attempts[0].scenarios.passed, run.webTasks.repair.affected.scenarioIds);
    assert.equal(results.length, 2);
    const { verification } = run;
    assert.equal(verification.passed, true);
    assert.notEqual(verification.webRevision.product, results[0]);
    assert.notEqual(verification.webRevision.product, results[1]);
    const repair = verification.webRevision.pages[0].visualRepair;
    assert.deepEqual(repair.criteria, ['photo-ui']);
    assert.equal(repair.style.file, 'src/approved/queue.repair.css');
    assert.match(repair.style.digest, /^[0-9a-f]{64}$/);
    const probes = verification.evidence.find(e => e.kind === 'visual-repair');
    assert.ok(probes.passed);
    assert.deepEqual(probes.repairs.map(r => r.locale + '/' + r.viewport), ['zh/desktop', 'zh/narrow', 'en/desktop', 'en/narrow']);
    assert.ok(probes.repairs.every(r => r.samples > 0));
    assert.equal(run.webTasks.repair.attempts[0].repairs.length, 4);
    assert.deepEqual(verification.review.revisionReview.map(entry => entry.id), ['queue']);
    assert.deepEqual(verification.evidence.find(e => e.kind === 'web-task').tasks, [1440, 390].map(width =>
      ({ id: 'approve', width, passed: true, steps: 4, records: true, reordered: true })));
    assert.ok(verification.coverage.every(layer => layer.complete));
    assert.ok(run.deliveryCommit);
    await verifyFreeze(run.workspace, run, { checks: true });
    const source = await readFile(join(run.workspace, 'src/approved/queue.jsx'), 'utf8');
    assert.match(source, /\(\) => approve\(row\)/);
    assert.match(source, /aria-labelledby="photo-title"/);
    assert.doesNotMatch(await readFile(join(run.workspace, '.appfoundry/prototype/queue.jsx'), 'utf8'), /photo-title/);

    await t.test('a new signed delta retains the reviewed accessibility fix and repeats the live task', async () => {
      const delta = { ...request, mode: 'incremental',
        productMarkdown: 'Show a short reminder to review one photo at a time and keep the other photos unchanged.',
        brief: { ...request.brief, changedFlowIds: ['approve'] } };
      const review = await controller.assess_requirements(delta);
      assert.ok(review.readyForReview);
      const next = await controller.startFromSpec({
        title: 'Queue instructions', mode: delta.mode, platforms: delta.platforms, idea, repoPath: run.workspace,
        expectedBaseCommit: run.deliveryCommit,
        spec: { productMarkdown: delta.productMarkdown, brief: delta.brief, approvedDigest: review.digest },
      });
      let updated;
      for (let i = 0; i < 12; i++) {
        assert.ok(await worker.tick());
        updated = await controller.get({ runId: next.id });
        assert.notEqual(updated.status, 'failed', updated.currentStage + ' ' + updated.error);
        if (updated.status === 'completed') break;
      }
      assert.equal(updated.status, 'completed');
      assert.equal(updated.repairCount, 0);
      assert.equal(updated.webTasks.continuation, true);
      assert.equal(updated.webTasks.comparisons, undefined);
      assert.equal(updated.baseCommit, run.deliveryCommit);
      assert.deepEqual(updated.verification.webRevision.trials, ['approve']);
      assert.notEqual(updated.verification.webRevision.product, verification.webRevision.product);
      assert.equal(updated.verification.review.revisionReview[0].id, 'queue');
      assert.equal(updated.verification.webRevision.pages[0].visualRepair.style.digest, repair.style.digest);
      assert.equal(updated.verification.evidence.find(e => e.kind === 'visual-repair').repairs.length, 4);
      await verifyFreeze(updated.workspace, updated, { checks: true });
      const read = root => readFile(join(root, 'src/approved/queue.jsx'), 'utf8');
      assert.equal(await read(run.workspace), source);
      assert.match(await read(updated.workspace), /aria-labelledby="photo-title"/);
      assert.match(await read(updated.workspace), /Review one photo/);
    });
  });
