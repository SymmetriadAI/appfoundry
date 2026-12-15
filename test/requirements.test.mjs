import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../lib/browser-host.mjs';
import { dispatchControl } from '../lib/control.mjs';
import { runChecks } from '../lib/stage-checks.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import { matchesRoute } from '../lib/feature-probe.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { validateBriefData } from '../lib/stage-validation.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { normalizeDecisionKeys } from '../lib/requirement-discovery.mjs';
import { materializeBrief, normalizeConfirmedSpec } from '../lib/confirmed-spec.mjs';
import { fixture } from '../test-support/discovery-fixture.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };
import sources from '../protocol/brief-v2.sources.json' with { type: 'json' };

const run = { platforms: ['web'], mode: 'new' };
const confirmed = value => ({ source: 'confirmed', value });
function cancellation() {
  return {
    id: 'cancel-run', title: '取消运行', kind: 'cancel', needs: [1], steps: [1], edges: [1],
    expected: '已取消且保留产物', page: { id: 'detail', route: '/?run=:id', states: ['confirm-cancel', 'cancelled'] },
    operationId: 'control',
    decisions: {
      permission: confirmed('操作者'), confirmation: confirmed('必须二次确认'), retention: confirmed('保留产物'),
      conflict: confirmed('展示服务器最新状态'), recovery: confirmed('不可恢复'),
    },
    machine: {
      initial: 'running', states: ['running', 'confirm', 'cancelled', 'done'], terminal: ['done', 'cancelled'],
      events: ['click', 'finish', 'confirm'], forbidden: [{ from: 'done', to: 'cancelled' }],
      transitions: [
        { from: 'running', event: 'click', to: 'confirm' }, { from: 'running', event: 'finish', to: 'done' },
        { from: 'running', event: 'confirm', to: null }, { from: 'confirm', event: 'click', to: null },
        { from: 'confirm', event: 'finish', to: 'done' }, { from: 'confirm', event: 'confirm', to: 'cancelled' },
      ],
    },
  };
}

function brief(feature = cancellation()) {
  return { version: 2, audiences: [{ id: 'user', name: '操作者', needs: ['停止任务'] }],
    flows: [{ id: 'handle', audienceId: 'user', platform: 'web', trigger: '任务运行中', steps: ['取消运行'],
      success: '已取消', edgeCases: ['同时交付'], features: [feature] }] };
}

test('decision spelling repair is limited to unambiguous model draft keys', () => {
  const draft = brief();
  const decisions = draft.flows[0].features[0].decisions;
  decisions.soldOut = { source: 'open', value: '如何处理售罄？' };
  const normalized = normalizeDecisionKeys(draft);
  assert.deepEqual(normalized.flows[0].features[0].decisions['sold-out'], decisions.soldOut);
  assert.equal(inspectRequirements(normalized, run).questions[0].key, 'sold-out');
  assert.throws(() => validateBriefData(draft, run), /soldOut/);
  decisions['sold-out'] = confirmed('不可购买');
  assert.deepEqual(normalizeDecisionKeys(draft), draft);
  assert.throws(() => validateBriefData(normalizeDecisionKeys(draft), run), /soldOut/);
});

test('missing decisions become stable questions and prevent confirmed handoff', () => {
  const draft = brief();
  const decisions = draft.flows[0].features[0].decisions;
  delete decisions.conflict;
  const report = inspectRequirements(draft, run);
  assert.equal(report.questions.length, 1);
  assert.match(report.questions[0].text, /取消运行.*冲突/);
  assert.deepEqual(report.questions, inspectRequirements(draft, run).questions);
  assert.throws(() => normalizeConfirmedSpec({ productMarkdown: '取消运行', brief: draft }, run), /冲突/);
  assert.deepEqual(normalizeConfirmedSpec({ productMarkdown: '取消运行', brief: brief() }, run).brief, brief());
});

test('unlinked needs, steps, missing negative paths, duplicate IDs and empty defaults fail closed', () => {
  for (const mutate of [
    b => b.audiences[0].needs.push('待办'),
    b => b.flows[0].steps.push('重试'),
    b => b.flows[0].edgeCases.splice(0),
    b => b.flows[0].features.push(cancellation()),
    b => { b.flows[0].features[0].decisions.permission.value = ' '; },
    b => { b.flows[0].features[0].machine = undefined; },
    b => { b.version = 1; },
  ]) {
    const input = brief();
    mutate(input);
    assert.throws(() => validateBriefData(input, run));
  }
});

test('model checker produces a witness for conflicts, holes, unreachable states and cycles with no exit', () => {
  for (const [mutate, error] of [
    [m => m.transitions.pop(), /confirm.*confirm/],
    [m => m.transitions.push(m.transitions[0]), /running.*click/],
    [m => m.states.push('lost') && m.terminal.push('lost'), /lost/],
    [m => m.transitions.push({ from: 'done', event: 'click', to: 'running' }), /done/],
    [m => m.forbidden.push({ from: 'running', to: 'cancelled' }), /running.*click.*confirm.*cancelled/],
    [m => { m.transitions[4].to = null; m.transitions[5].to = 'confirm'; m.transitions[2].to = 'cancelled'; }, /confirm/],
  ]) {
    const item = cancellation();
    mutate(item.machine);
    assert.throws(() => validateBriefData(brief(item), run), error);
  }
});

test('feature, page states, operations and executable criteria must agree in both directions', () => {
  const input = brief();
  const pages = [{ ...cancellation().page, platform: 'web', flowIds: ['handle'] }];
  const cases = [{ id: 'cancel-check', platform: 'web', kind: 'functional', flowIds: ['handle'], featureIds: ['cancel-run'] }];
  const link = () => traceRequirements(input, run, { pages, cases, operations: new Set(['control']) });
  assert.deepEqual(link().rows[0].caseIds, ['cancel-check']);
  pages[0].states.shift();
  assert.throws(link, /confirm-cancel/);
  pages[0].states.unshift('confirm-cancel');
  cases[0].featureIds = [];
  assert.throws(link, /cancel-run/);
  cases[0].featureIds = ['cancel-run', 'orphan'];
  assert.throws(link, /orphan/);
  cases[0].featureIds.pop();
  input.flows[0].features[0].operationId = 'wrong';
  assert.throws(link, /wrong/);
});

test('incremental merge retains feature definitions and rejects unannounced edits', () => {
  const inc = { ...run, mode: 'incremental' };
  const delta = { ...brief(), changedFlowIds: [] };
  delta.flows[0].features[0].title = '重试';
  assert.throws(() => materializeBrief(delta, brief(), inc), /changedFlowIds/);
  const partial = { ...brief(), audiences: [], changedFlowIds: ['handle'] };
  assert.deepEqual(materializeBrief(normalizeConfirmedSpec({ productMarkdown: '取消', brief: partial }, inc).brief,
    brief(), inc).flows, brief().flows);
});

test('runtime route matching checks location without storing dynamic IDs', () => {
  assert.ok(matchesRoute('/run/:id?view=logs', 'http://localhost/run/123?view=logs'));
  assert.ok(matchesRoute('/?run=:id', 'http://localhost/?run=123'));
  assert.ok(!matchesRoute('/?run=:id', 'http://localhost/'));
  assert.ok(!matchesRoute('/run/:id', 'http://localhost/run/123/details'));
  assert.ok(!matchesRoute('/run/:id?view=logs', 'http://localhost/run/123?view=account'));
  assert.ok(!matchesRoute('/', 'about:blank'));
});

test('important decisions cannot be closed with an assumption or unresolved text', () => {
  const input = brief();
  const f = input.flows[0].features[0];
  f.decisions.retention = { source: 'default', value: '清除记录' };
  f.decisions.permission = confirmed('待确认');
  const report = inspectRequirements(input, run);
  assert.deepEqual(report.questions.map(q => q.key), ['permission', 'retention']);
  assert.equal(report.rows[0].decisions.retention.source, 'open');
  assert.throws(() => validateBriefData(input, run), /保留/);
});

test('a change to a previously modeled flow needs a reason before a feature can disappear', () => {
  const inc = { ...run, mode: 'incremental' };
  const next = { ...brief(), changedFlowIds: ['handle'] };
  next.flows[0].features[0].id = 'new-cancel';
  assert.throws(() => materializeBrief(next, brief(), inc), /cancel-run/);
  next.flows[0].removedFeatures = [{ id: 'cancel-run', reason: '更换为用户明确要求的新流程' }];
  assert.equal(materializeBrief(next, brief(), inc).flows[0].features[0].id, 'new-cancel');
});

test('control checks the draft without enqueuing and rejects unresolved confirmed specs', async t => {
  const { controller } = await fixture(t);
  const draft = brief();
  delete draft.flows[0].features[0].decisions.conflict;
  const report = await dispatchControl(controller, { action: 'assess_requirements', ...run, brief: draft });
  assert.equal(report.pending, 1);
  assert.equal(report.rows[0].transitions, 6);
  const params = { action: 'start_from_spec', ...run, title: '取消运行', spec: { productMarkdown: '取消运行', brief: draft } };
  await assert.rejects(dispatchControl(controller, params), { status: 400 });
  assert.equal((await controller.list()).runs.length, 0);
  params.spec.brief = brief();
  await assert.rejects(dispatchControl(controller, params), { status: 400 });
  params.idea = sources.idea;
  params.spec = { productMarkdown: sources.productMarkdown, brief: example };
  const assessment = await controller.assess_requirements({ ...run, ...sources, brief: example });
  assert.equal(assessment.readyForReview, true);
  await assert.rejects(dispatchControl(controller, params), /approvedDigest/);
  params.spec.approvedDigest = assessment.digest;
  await assert.rejects(dispatchControl(controller, { ...params, spec: { ...params.spec, revision: 2 } }), /approvedDigest/);
  const accepted = await dispatchControl(controller, params);
  assert.equal(accepted.requirements.rows[0].id, 'cancel-run');
  assert.equal(accepted.requirements.pending, 0);
  assert.equal(accepted.currentStage, 'design');
});

async function discover(t, revise = false, scoped = false) {
  const { controller, worker } = await fixture(t);
  const { id: runId } = await controller.start({ ...run, title: 'AppFoundry',
    ...(scoped && { scopeTopics: [{ id: 'install', label: '本地启动', challenge: '拒绝剪贴板权限后仍能获取完整命令' }] }),
    reviewGates: ['prototype'], idea: (revise ? '双语' : '') + '介绍页提供本地启动和可复制命令' });
  async function tick() {
    assert.ok(await worker.tick());
    const current = await controller.get({ runId });
    assert.notEqual(current.status, 'failed', current.error + JSON.stringify(current.verification?.evidence?.filter(e => !e.passed)));
    return current;
  }
  if (scoped) {
    const first = await tick();
    assert.deepEqual(first.questions.map(q => q.id), ['scope-custom-install']);
    await controller.answer({ runId, expectedRound: 0, answers: [{ id: first.questions[0].id, answer: '纳入本地启动链接和复制命令' }] });
  }
  const waiting = await tick();
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.requirements.pending, 1);
  assert.equal(waiting.requirementsDraft, undefined);
  assert.equal(waiting.artifacts.length, 0);
  assert.match(waiting.questions[0].text, /复制命令.*失败/);
  await controller.answer({ runId, expectedRound: Number(scoped), answers: [{ id: waiting.questions[0].id, answer: '选中文本以便手动复制' }] });
  const proposal = await tick();
  assert.equal(proposal.status, 'waiting');
  assert.equal(proposal.artifacts.length, 0);
  assert.equal(proposal.requirementsReview.revision, 1);
  assert.equal(proposal.requirementsReview.ledger.length, 5 + Number(scoped));
  assert.equal(proposal.requirementsReview.ledger[1 + Number(scoped)].questionId, waiting.questions[0].id);
  assert.equal(proposal.requirements.rows[0].scenarioCount, 3);
  assert.deepEqual(proposal.requirements.ruleCoverage, { linked: 5, missing: 0, excluded: 0 });
  const approval = { action: 'review_requirements', runId, expectedDigest: proposal.requirementsReview.digest, decision: 'approve' };
  await assert.rejects(controller.answer({ runId, answers: [] }), { status: 409 });
  await assert.rejects(dispatchControl(controller, { ...approval, expectedDigest: '1'.repeat(64) }), { status: 409 });
  if (revise) {
    await dispatchControl(controller, { ...approval, decision: 'revise', feedback: '重复复制后显示已复制。' });
    const revised = await tick();
    assert.equal(revised.requirementsReview.revision, 2);
    assert.deepEqual(revised.requirementsReview.changed, ['copy-setup.duplicates']);
    assert.equal(revised.requirements.rows[0].decisions.duplicates.value, '重复复制后显示已复制。');
    await assert.rejects(dispatchControl(controller, approval), { status: 409 });
    approval.expectedDigest = revised.requirementsReview.digest;
  }
  const approved = await dispatchControl(controller, approval);
  assert.equal(approved.specification.digest, approval.expectedDigest);
  assert.equal(approved.requirementsReview, undefined);
  assert.equal(approved.approvedProduct, undefined);
  await assert.rejects(dispatchControl(controller, approval), { status: 409 });
  const ready = await tick();
  assert.equal(ready.specification.commit, ready.checkpoint);
  assert.equal(ready.requirements.pending, 0);
  assert.equal(ready.currentStage, 'design');
  assert.ok(ready.events.some(e => e.type === 'requirements-repair' && e.message.includes('手动复制')));
  const artifact = await controller.artifact({ runId, artifactId: ready.artifacts.find(a => a.path.endsWith('brief.json')).id });
  assert.equal(JSON.parse(artifact.content).flows[0].features[0].decisions.failure.value, '选中文本以便手动复制');
  return { tick, controller };
}

test('a missing decision pauses the worker and independent scope review repairs an omission', { skip: process.platform === 'win32' }, discover);

test('Web discovery hands the same platform rules and complete drafts to independent review and repair',
  { skip: process.platform === 'win32' }, t => discover(t, true));

test('formal discovery through Chromium, repair, re-verification and delivery rejects stale state observations', {
  skip: chromiumUnavailable || process.platform === 'win32', timeout: 100000,
}, async t => {
  const original = process.env.APPFOUNDRY_CHECK_RUNNER;
  t.after(() => {
    if (original === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER;
    else process.env.APPFOUNDRY_CHECK_RUNNER = original;
  });
  process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
  const { tick, controller } = await discover(t, false, true);
  let draft = await tick();
  while (draft.currentStage !== 'frontend' && draft.status === 'queued') draft = await tick();
  if (draft.status === 'waiting') {
    await controller.review_prototype({ runId: draft.id, expectedAttempt: draft.prototypeReview.attempt, decision: 'approve' });
    draft = await tick();
  }
  assert.deepEqual(draft.requirements.rows[0].caseIds, ['local-start']);
  let current = draft;
  for (let n = 0; n < 9 && current.status === 'queued'; n++) {
    current = await tick();
    if (current.status === 'waiting') {
      assert.equal(current.currentStage, 'prototype');
      current = await controller.review_prototype({ runId: current.id, expectedAttempt: current.prototypeReview.attempt, decision: 'approve' });
    }
  }
  assert.ok(current.prototypeReview.approved);
  assert.equal(current.status, 'completed');
  assert.equal(current.repairCount, 1);
  const rules = current.verification.coverage.find(layer => layer.layer === 'web-e2e').rules;
  assert.equal(rules.length, 5);
  assert(rules.every(rule => rule.expected > 0 && rule.passed === rule.expected));
  assert.deepEqual(current.verification.evidence.find(c => c.kind === 'web-e2e').features.map(f => f.state), ['default', 'setup']);
  const cwd = current.workspace;
  await verifyFreeze(cwd, current, { checks: true });
  const frozen = JSON.parse(await readFile(join(cwd, '.appfoundry/requirements.json')));
  assert.equal(frozen.approval.digest, current.specification.digest);
  assert.deepEqual(frozen.reviewCases[0].parentCases, ['local-start']);
  assert.equal(frozen.reviewCases[0].challenge, '拒绝剪贴板权限后仍能获取完整命令');
  assert.ok(current.verification.review.reviewedCaseIds.includes('review-custom-install'));
  assert.deepEqual(current.verification.evidence.find(c => c.kind === 'web-e2e').features[0].entryIds,
    ['entry-copy-setup', 'control-copy-setup-1']);
  assert.equal(frozen.rows[0].scenarios.length, 3);
  const [coverage] = current.verification.coverage;
  assert.deepEqual([coverage.layer, coverage.expected, coverage.passed, coverage.complete], ['web-e2e', 7, 7, true]);
  assert.equal(current.verification.evidence.find(c => c.kind === 'scenario').scenarios.passed.length, 7);
  assert(current.artifacts.some(a => a.path === '.appfoundry/scenarios.json'));
  const { recordFeature } = await import(pathToFileURL(join(cwd, '.appfoundry/feature-probe.mjs')).href);
  const chromium = await launchChromium();
  try {
    const page = await chromium.newPage();
    await page.goto(pathToFileURL(join(cwd, 'src/index.html')).href);
    const primary = page.locator('.primary');
    await assert.rejects(recordFeature('unrelated', primary), /agreed route/);
    await primary.evaluate(node => { node.style.opacity = '0'; });
    await assert.rejects(recordFeature('local-start', primary), /invisible/);
    await primary.evaluate(node => { node.style.opacity = ''; });
    await page.evaluate(() => document.querySelector('.copy').setAttribute('data-af-feature', 'orphan'));
    await assert.rejects(recordFeature('local-start', primary), /Unmapped/);
    await page.evaluate(() => document.querySelector('.primary').setAttribute('data-af-state', 'unconfirmed'));
    await assert.rejects(recordFeature('local-start', primary), /agreed route/);
  } finally { await chromium.close(); }
  const script = join(cwd, 'browser.test.mjs');
  const source = await readFile(script, 'utf8');
  const stale = await runChecks({ cwd, run: current });
  assert.ok(stale.passed);
  const adapter = join(cwd, 'tests/appfoundry/web-e2e.mjs');
  const originalAdapter = await readFile(adapter, 'utf8');
  await writeFile(adapter, originalAdapter.replace("effects:edge?{}:{clipboard:'write'}", "effects:{}"));
  const regression = await runChecks({ cwd, run: current });
  assert(regression.evidence.find(e => e.kind === 'web-e2e').passed);
  assert.equal(regression.passed, false);
  assert.equal(regression.coverage[0].passed, 5);
  assert.equal(regression.evidence.find(e => e.kind === 'scenario').scenarios.failed.length, 2);
  assert.deepEqual(regression.coverage[0].rules.filter(r => r.passed !== r.expected).map(r => r.id).sort(),
    ['copy-setup/decision:duplicates', 'copy-setup/success']);
  await writeFile(adapter, originalAdapter.replace('await browser.close();', 'await browser.close(); process.exit(0);'));
  const interrupted = await runChecks({ cwd, run: current });
  const check = interrupted.evidence.find(e => e.kind === 'scenario');
  assert.equal(check.exitCode, 0);
  assert.equal(check.scenarios.partial, true);
  assert.equal(check.scenarios.passed.length, coverage.expected);
  assert.equal(check.passed, false);
  assert.equal(interrupted.coverage[0].complete, false);
  assert.equal(interrupted.passed, false);
  assert.match(check.output, /缺少场景终报/);
  await writeFile(adapter, originalAdapter);
  await writeFile(script, source.replace("await recordFeature('local-start', page.locator('.copy').first());", ''));
  const failed = await runChecks({ cwd, run: current });
  const browser = failed.evidence.find(c => c.kind === 'web-e2e');
  assert.equal(browser.exitCode, 0);
  assert.equal(failed.passed, false);
  assert.match(browser.output, /copy-setup\/setup/);
  await writeFile(join(cwd, '.appfoundry/feature-probe.mjs'), 'overridden');
  await assert.rejects(verifyFreeze(cwd, current), /changed/);
});
