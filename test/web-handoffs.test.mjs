import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { launchChromium } from '../lib/browser-host.mjs';
import { createController } from '../lib/engine.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { compareScenarios, readScenarioEvidence, rehearsalChecks, scenarioChecks, summarizeScenarios } from '../lib/scenario-checks.mjs';
import { compileScenarios, sealScenarios } from '../lib/scenario-plan.mjs';
import { digest, stepsFor, webHandoffOf } from '../lib/scenario-runner.mjs';
import { paths, readJSON } from '../lib/stage-files.mjs';
import { compileWebTasks, compositionBrief } from '../lib/web-task-plan.mjs';
import { impactedTasks } from '../lib/web-repair.mjs';
import { photoHandoff } from '../protocol/photo-handoff.example.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { studio } from '../test-support/photo-handoff.mjs';

const run = { id: 'photos', protocolVersion: 33, mode: 'new', platforms: ['web'], requirementsPolicy: 2 };

function compile() {
  const { brief, productMarkdown } = photoHandoff();
  const acceptance = { cases: brief.flows.map(flow => ({
    id: flow.id, kind: 'functional', platform: 'web', flowIds: [flow.id], featureIds: [flow.features[0].id],
    facts: { stored: true },
  })) };
  const requirements = traceRequirements(brief, run, acceptance);
  const plan = compileScenarios(run, brief, requirements, acceptance);
  const handoffs = plan.scenarios.filter(webHandoffOf);
  return { brief, acceptance, plan, handoffs, requirements, tasks: compileWebTasks(run, brief, productMarkdown) };
}

test('approval binds each role and identity to a shared clause, without merging authors or access', async () => {
  const { tasks, handoffs, requirements, brief, acceptance } = compile();
  const assessment = await createController().assess_requirements(photoHandoff());
  assert.equal(assessment.readyForReview, true);
  assert.deepEqual(assessment.webHandoffs, tasks.handoffs);
  assert.equal(tasks.groups.length, 3);
  assert.deepEqual(tasks.handoffs[0].legs.map(leg => leg.actor), ['client', 'editor', 'client']);
  const editor = compositionBrief(tasks, tasks.groups.find(g => g.id === 'deliver'));
  assert.deepEqual(editor.handoffs[0].legs, [{ ...tasks.handoffs[0].legs[1], position: 2 }]);
  assert.deepEqual(editor.contracts.map(c => c.id), ['deliver']);
  assert.deepEqual(handoffs.map(s => s.input.width), [1440, 390]);
  assert.equal(tasks.contracts.find(item => item.id === 'deliver').access.client, 'deny');
  const affected = impactedTasks(tasks, { trials: tasks.tasks }, {
    evidence: [{ id: 'scenarios-web-e2e', passed: false, scenarios: { failed: [handoffs[0].id] } }],
  }, { scenarios: handoffs });
  assert.deepEqual(affected.taskIds, ['request', 'deliver', 'receive']);
  assert.deepEqual(affected.scenarioIds, handoffs.map(item => item.id));
  assert.equal(affected.global, false);
  delete requirements.webHandoffs;
  assert.throws(() => compileScenarios(run, brief, requirements, acceptance), /handoff plan changed/);
  delete brief.assurance.webHandoffs;
  const without = await createController().assess_requirements({ ...photoHandoff(), brief });
  assert.notEqual(without.digest, assessment.digest);
  assert.equal(without.webHandoffs, undefined);
});

test('a handoff cannot use an unrelated, unverified or inactive identity or cross an undeclared boundary', () => {
  const invalid = (change, match) => {
    const { brief } = photoHandoff();
    const { webHandoffs } = brief.assurance;
    change(webHandoffs[0], brief);
    assert.throws(() => inspectRequirements(brief, run), match);
  };
  invalid(item => { item.legs[1].journey = 'unknown'; }, /active journey/);
  invalid(item => { item.legs.splice(1, 1); }, /different actor/);
  invalid(item => { item.legs[1].identity = 'product-name'; }, /record identity/);
  invalid((item, data) => { data.flows[2].features[0].page.journeys[0].steps.pop(); }, /signed result/);
  invalid(item => { item.entity = 'other'; }, /authorized/);
  invalid(item => { item.source = 'unknown'; }, /source-linked/);
  invalid((item, data) => { data.assurance.rules[0].effects = {}; }, /initial writer/);
  invalid((item, data) => { data.assurance.webHandoffs.push(item); }, /Duplicate/);
  assert.throws(() => inspectRequirements(photoHandoff().brief, { ...run, protocolVersion: 32 }), /protocol v33/);
});

test('a repair can repeat just the two handoff paths without certifying any other scenario',
  { skip: chromiumUnavailable }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'af-repeat-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const { brief, requirements, acceptance, handoffs } = compile();
    await mkdir(join(cwd, '.appfoundry'));
    await mkdir(join(cwd, 'tests/appfoundry'), { recursive: true });
    const file = join(cwd, 'tests/appfoundry/web-e2e.mjs');
    await copyFile(new URL('../test-support/photo-handoff.mjs', import.meta.url), file);
    await appendFile(file, `
      import { chromium } from ${JSON.stringify(import.meta.resolve('playwright'))};
      const browser = await chromium.launch();
      export const shutdown = () => browser.close();
      export async function openHandoff(input) {
        const app = await studio(browser, { swapped: process.env.WRONG_PHOTO === '1' });
        const session = await app.openHandoff(input);
        return { openActor: session.openActor, close: async () => {
          try { await session.close(); } finally { await app.close(); }
        } };
      }
    `);
    await copyFile(new URL('../lib/feature-probe.mjs', import.meta.url), join(cwd, paths.featureProbe));
    await sealScenarios(cwd, run, brief, { requirements, acceptance });
    const ids = handoffs.map(item => item.id);
    const [{ coverage: full }] = await scenarioChecks(cwd, run);
    assert.ok(full.rows.length > ids.length);
    for (const bad of [['unknown'], [ids[0], ids[0]], []]) await assert.rejects(rehearsalChecks(cwd, run, bad), /rehearsal/);
    for (const wrong of [true, false]) {
      const [{ args, coverage }] = await rehearsalChecks(cwd, run, ids.toReversed());
      assert.deepEqual(coverage.rows.map(row => row.id), ids);
      assert.equal(coverage.planHash, full.planHash);
      const command = promisify(execFile)(process.execPath, args, { cwd, env: { ...process.env, WRONG_PHOTO: wrong ? '1' : '0' } });
      if (wrong) await assert.rejects(command, error => error.code === 1 && !error.stderr.includes('private-proof'));
      else await command;
      const results = await readScenarioEvidence(cwd, coverage);
      if (wrong) assert.deepEqual(results.stops, ids.map(id => ({ id, leg: 2, reason: 'identity' })));
      else assert.deepEqual(results, { passed: ids, failed: [], missing: [] });
      const evidence = await readJSON(cwd, coverage.path);
      assert.throws(() => compareScenarios(full, evidence), /批次/);
      assert.ok(compareScenarios(full, { ...evidence, token: full.token }).missing.length > 0);
    }
  });

test('three sessions share one store and compare live identities and final state on two widths',
  { skip: chromiumUnavailable }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'af-handoffs-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const { brief, requirements, acceptance } = compile();
    await mkdir(join(cwd, '.appfoundry'));
    await mkdir(join(cwd, 'tests/appfoundry'), { recursive: true });
    await copyFile(new URL('../test-support/photo-handoff.mjs', import.meta.url), join(cwd, 'tests/appfoundry/web-e2e.mjs'));
    await copyFile(new URL('../lib/feature-probe.mjs', import.meta.url), join(cwd, paths.featureProbe));
    await sealScenarios(cwd, run, brief, { requirements, acceptance });
    const plan = await readJSON(cwd, paths.scenarioPlan);
    const handoffs = plan.scenarios.filter(webHandoffOf);
    const [{ coverage }] = await scenarioChecks(cwd, run);
    assert.deepEqual(coverage.rows.filter(r => r.handoff).map(r => r.handoff.width), [1440, 390]);
    const { exercise } = await import(pathToFileURL(join(cwd, paths.scenarioRunner)).href);
    const browser = await launchChromium();
    t.after(() => browser.close());
    for (const item of handoffs) {
      const app = await studio(browser);
      try {
        const entry = await fetch(app.origin);
        assert.equal(entry.status, 200);
        assert.doesNotMatch(await entry.text(), /private-proof|requested|delivered/);
        const denied = await fetch(app.origin + '/deliver?photo=b', { method: 'POST' });
        assert.equal(denied.status, 403);
        assert.equal(await denied.text(), '');
        const trace = await exercise(app, plan, item);
        assert.equal(trace, digest([item.id, ...stepsFor(plan, item)]));
        assert.equal(trace, coverage.rows.find(row => row.id === item.id).trace);
        assert.ok(app.disposed);
        assert.deepEqual(app.actors, ['client', 'editor', 'client']);
        assert.deepEqual(app.order[0], ['Open A', 'Open B']);
        assert.deepEqual(app.order[1], ['Open B', 'Open A']);
        assert.deepEqual(app.rows(), [['b', 'delivered', 2], ['a', 'requested', 0]]);
      } finally { await app.close(); }
    }
    for (const [issue, leg, reason] of [['swapped', 2, 'identity'], ['stale', 3, 'journey'], ['reused', 2, 'session']]) {
      const app = await studio(browser, { [issue]: true });
      try {
        await assert.rejects(exercise(app, plan, handoffs[0]), error => {
          assert.equal(error.leg, leg);
          assert.equal(error.reason, reason);
          assert.doesNotMatch(error.message, /private-proof|127\.0\.0\.1|session=/);
          return true;
        });
        assert.ok(app.disposed);
        if (issue === 'swapped') assert.deepEqual(app.rows(), [['b', 'requested', 1], ['a', 'requested', 0]]);
      } finally { await app.close(); }
    }
  });

test('handoff reports keep only bounded leg numbers and failure codes', () => {
  const header = { version: 1, layer: 'web-e2e', planHash: 'digest', token: 'batch' };
  const coverage = { ...header, rows: [1440, 390].map(width => ({
    id: 'leg-' + width, caseId: 'request', trace: 'valid', handoff: { id: 'retouch', width, length: 3 },
  })) };
  const results = [{ id: 'leg-1440', status: 'passed', trace: 'valid' },
    { id: 'leg-390', status: 'failed', leg: 2, reason: 'identity' }];
  const scenarios = compareScenarios(coverage, { ...header, results });
  const [layer] = summarizeScenarios([{ id: 'scenarios', coverage }], [{ id: 'scenarios', kind: 'scenario', scenarios }]);
  assert.deepEqual(layer.handoffs, [{ id: 'retouch', width: 1440, status: 'passed' },
    { id: 'retouch', width: 390, status: 'failed', leg: 2, reason: 'identity' }]);
  Object.assign(results[1], { leg: 99, reason: 'sensitive' });
  assert.deepEqual(compareScenarios(coverage, { ...header, results }).stops, undefined);
  results[1].leg = 1;
  assert.deepEqual(compareScenarios(coverage, { ...header, results }).stops, [{ id: 'leg-390', leg: 1 }]);
});
