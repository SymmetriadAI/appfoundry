import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareWebBrief } from '../lib/web-mapping.mjs';
import { inspectRequirements } from '../lib/requirements.mjs';
import { finishDiscovery, nextDecisionRound } from '../lib/requirement-discovery.mjs';
import { withDraftPreflight } from '../lib/draft-preflight.mjs';
import { createController } from '../lib/engine.mjs';
import { createStore } from '../lib/store.mjs';
import { dispatchControl } from '../lib/control.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };

const run = { mode: 'new', protocolVersion: 25, platforms: ['web'], requirementsPolicy: 2, conversation: [] };
const feature = brief => brief.flows[0].features[0];
const draft = () => {
  const b = structuredClone(example);
  feature(b).page.states = ['default'];
  return b;
};
const product = '点击“结束任务”按钮后显示“确认结束”标题。';
const raw = text => {
  const b = draft();
  feature(b).expected = text;
  delete b.assurance;
  return b;
};
async function workspace(t) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'af-map-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
}

test('source-linked Web preflight derives a journey and binds only the prepared draft to approval', async t => {
  const home = await workspace(t);
  const controller = createController(createStore({ home, url: '', key: '' }));
  const brief = draft();
  const productMarkdown = product;
  const f = feature(brief);
  f.kind = 'action';
  delete f.machine;
  f.decisions = { failure: { source: 'default', value: '请求失败时保留任务并提示重试' },
    duplicates: { source: 'default', value: '重复点击只打开一个确认对话框' } };
  const { entity, access, exceptions } = brief.assurance.rules[0];
  brief.assurance.rules = [{ feature: f.id, entity, access, exceptions, effects: {} }];
  brief.assurance.links = ['idea-1', 'prd-1'].map(source => ({ source, targets: [f.id] }));
  const params = { idea: '打开结束任务确认框', platforms: ['web'], productMarkdown, brief };
  const before = structuredClone(params);
  const review = await dispatchControl(controller, { action: 'assess_requirements', ...params, deriveWeb: true });
  assert.deepEqual(params, before);
  assert.equal(review.readyForReview, true);
  assert.equal(review.webCoverage.inJourneys, 2);
  assert.deepEqual(review.webOutcomes.noComparison, [f.id]);
  assert.equal(review.webCoverage.journeys[0].locale, 'zh-CN');
  assert.deepEqual(review.webMapping.derived.map(d => [d.source, d.control.role, d.control.name]),
    [['prd-1', 'button', '结束任务'], ['prd-1', 'heading', '确认结束']]);
  const again = await controller.assess_requirements({ ...params, deriveWeb: true, brief: review.preparedBrief });
  assert.equal(again.digest, review.digest);
  const input = { ...params, title: '结束任务', spec: { productMarkdown, brief, approvedDigest: review.digest } };
  await assert.rejects(controller.startFromSpec(input), /approvedDigest/);
  input.spec.brief = review.preparedBrief;
  const started = await controller.startFromSpec(input);
  assert.equal(started.requirements.webCoverage.inJourneys, 2);
  assert.deepEqual(started.requirements.webOutcomes, review.webOutcomes);
  assert.equal(started.specification.digest, review.digest);
});

test('inference respects source ownership, typed scopes, sensitive text, negation, existing mappings and incremental scope', () => {
  const b = raw('在“收件人”表单中点击“提交”按钮后显示“已保存”标题。');
  const { preparedBrief } = prepareWebBrief(b, undefined, run);
  const [submit] = feature(preparedBrief).page.controls;
  assert.deepEqual(submit.within, { role: 'form', name: '收件人' });
  assert.equal(submit.name, '提交');
  const entered = raw('Within "Shipping", click "Add" to show the "Recipient" textbox.');
  const preview = prepareWebBrief(entered, undefined, run);
  assert.equal(feature(preview.preparedBrief).page.journeys[0].locale, 'en');
  assert.deepEqual(preview.webMapping.derived[0].control.within, { role: 'group', name: 'Shipping' });
  const negative = raw('Do not click "Delete". Enter "Password". Enter "account@example.org".');
  assert.deepEqual(prepareWebBrief(negative, undefined, run).webMapping.derived, []);
  const changed = { ...b, changedFlowIds: [] };
  assert.deepEqual(prepareWebBrief(changed, product, { ...run, mode: 'incremental' }).preparedBrief, changed);
  const explicit = raw('Click "Add" to display the "Success" heading.');
  feature(explicit).page.entry = { state: 'default', role: 'link', name: 'Create' };
  assert.deepEqual(prepareWebBrief(explicit, undefined, run).preparedBrief, explicit);
  const linked = draft();
  linked.assurance.links = [{ source: 'prd-1', targets: ['other'] }];
  assert.deepEqual(prepareWebBrief(linked, product, run).webMapping.derived, []);
});

test('v26 infers an absent result only from an explicit initial state linked to the same role and feature', async t => {
  const current = { ...run, protocolVersion: 26 };
  const conditions = [
    ['The "Order summary" region is initially hidden.', 'Click "Details" to show the "Order summary" region.', 'region'],
    ['“确认结束”对话框默认不显示。', '点击“结束任务”按钮后显示“确认结束”对话框。', 'dialog'],
  ];
  for (const [before, after, role] of conditions) {
    const b = raw(after);
    const source = before + '\n' + after;
    const derive = (text, version = current) => prepareWebBrief(b, text, version);
    const { preparedBrief, webMapping } = derive(source);
    const { controls, journeys } = feature(preparedBrief).page;
    assert.equal(controls[1].role, role);
    assert.equal(webMapping.derived[1].source, 'prd-2');
    assert.equal(webMapping.derived[1].absenceSource, 'prd-1');
    assert.deepEqual(journeys[0].steps.map(s => s.action), ['observe', 'click', 'observe']);
    assert.deepEqual(journeys[0].steps[0].absent, [controls[1].key]);
    assert.equal(feature(derive(after).preparedBrief).page.journeys[0].steps.length, 2);
    assert.equal(feature(derive(source, run).preparedBrief).page.journeys, undefined);
    assert.deepEqual(prepareWebBrief(preparedBrief, source, current).preparedBrief, preparedBrief);
    const result = await createController().assess_requirements({ brief: b, productMarkdown: source,
      deriveWeb: true, platforms: ['web'] });
    const [journey] = result.webCoverage.journeys;
    assert.deepEqual(journey.absences, [{ step: 1, controls: [journey.controls[2]] }]);
    assert.equal(result.webCoverage.inJourneys, 2);
    assert.deepEqual(result.webOutcomes.compared[0].checks, [{ journey: journey.id, step: 3, kind: 'appeared' }]);
  }
  const [before, after] = conditions[0];
  const b = raw(after);
  for (const other of [before.replace('region', 'heading'), before.replace('summary', 'total'),
    before.replace('initially hidden', 'not initially hidden'), 'If disabled, ' + before]) {
    const { preparedBrief } = prepareWebBrief(b, other + '\n' + after, current);
    assert.equal(feature(preparedBrief).page.journeys[0].steps.length, 2);
  }
  const linked = draft();
  linked.assurance.links = [{ source: 'prd-1', targets: ['other'] }, { source: 'prd-2', targets: [feature(linked).id] }];
  assert.equal(feature(prepareWebBrief(linked, before + '\n' + after, current).preparedBrief).page.journeys[0].steps.length, 2);
  const cwd = await workspace(t);
  await withDraftPreflight(cwd, current, undefined, async () => {
    await writeFile(join(cwd, '.appfoundry/brief.json'), JSON.stringify(b));
    await writeFile(join(cwd, '.appfoundry/PRODUCT.md'), before + '\n' + after);
    const output = execFileSync(process.execPath, ['.appfoundry/check-draft.mjs', '--web-mapping'], { cwd });
    assert.deepEqual(JSON.parse(output), prepareWebBrief(b, before + '\n' + after, current));
  });
});

test('missing trigger, effect and repeated action scope have distinct stable questions without a digest', async () => {
  const controller = createController();
  const b = raw('每行的操作同名，点击后结果待定。');
  const inspect = () => controller.assess_requirements({ ...run, brief: b, deriveWeb: true });
  const first = await inspect();
  assert.equal(first.readyForReview, false);
  assert.equal(first.digest, undefined);
  assert.deepEqual(first.questions.map(q => q.key), ['web-trigger', 'web-result', 'web-scope']);
  assert.deepEqual((await inspect()).questions, first.questions);
  feature(b).decisions['web-trigger'] = { source: 'confirmed', value: '点编辑' };
  await assert.rejects(inspect(), /落实到页面控件/);
  await assert.rejects(controller.assess_requirements({ ...run, brief: b, platforms: ['mobile'], deriveWeb: true }), /Web/);
});

test('draft helper and worker ask the same interaction questions and reject answers without mappings', async t => {
  const cwd = await workspace(t);
  const b = raw('点击“提交”按钮。');
  const path = join(cwd, '.appfoundry/brief.json');
  await withDraftPreflight(cwd, run, undefined, async () => {
    await writeFile(path, JSON.stringify(b));
    await writeFile(join(cwd, '.appfoundry/PRODUCT.md'), '订单操作');
    const check = (...args) => JSON.parse(execFileSync(process.execPath, ['.appfoundry/check-draft.mjs', ...args], { cwd }));
    const mapped = check('--web-mapping');
    assert.equal(mapped.webMapping.derived[0].control.name, '提交');
    const pending = check().pending;
    assert.deepEqual(pending.map(q => q.key), ['web-result']);
    const result = await finishDiscovery({ cwd, run, discoveryRepairs: 0 }, {}, assert.fail, assert.fail);
    assert.deepEqual(result.questions, pending.map(({ id, text }) => ({ id, text })));
    assert.deepEqual(result.requirementsDraft, mapped.preparedBrief);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), result.requirementsDraft);
  });
});

test('answered questions are drained across batches without repeating answered IDs or weakening scope', () => {
  const b = raw('点击“完成”按钮。');
  const flow = b.flows[0];
  const f = feature(b);
  for (let i = 1; i < 6; i++) flow.features.push({ ...structuredClone(f), id: 'finish-' + i });
  const { preparedBrief } = prepareWebBrief(b, undefined, run);
  const report = inspectRequirements(preparedBrief, run);
  assert.equal(report.questions.length, 6);
  const answers = report.questions.slice(0, 4).map(({ id }) => ({ id, answer: '显示已完成' }));
  const next = nextDecisionRound({ ...run, requirementsDraft: preparedBrief, conversation: [{ answers }] });
  assert.deepEqual(next.questions.map(q => q.id), report.questions.slice(4).map(q => q.id));
  assert.equal(nextDecisionRound({ ...run, protocolVersion: 24, requirementsDraft: preparedBrief, conversation: [{ answers }] }), undefined);
});
