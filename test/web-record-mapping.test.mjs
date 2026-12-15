import assert from 'node:assert/strict';
import test from 'node:test';
import { createController } from '../lib/engine.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { compileScenarios } from '../lib/scenario-plan.mjs';
import { prepareWebBrief } from '../lib/web-mapping.mjs';
import { recordProject, recordRun as run } from '../test-support/record-project.mjs';

const map = (p, options) => prepareWebBrief(p.brief, p.request.productMarkdown, run, options);
function replaceClause(project, number, text) {
  const lines = project.request.productMarkdown.split('\n');
  lines[number - 1] = text;
  project.request.productMarkdown = lines.join('\n');
}

test('history gaps enter real discovery and an imported source audit stays read-only', async () => {
  const p = recordProject();
  delete p.reading.page.journeys;
  for (const feature of [p.reading, p.detail]) for (const control of feature.page.controls) delete control.critical;
  replaceClause(p, 1, '从搜索历史中选择历史记录，恢复原先的日期。');
  replaceClause(p, 3, '删除搜索历史中选中的记录。');
  replaceClause(p, 4, '刷新页面后仍保留未清除的记录。');
  const before = structuredClone(p.brief);
  const keys = ['web-record-recall', 'web-record-clear', 'web-record-reload', 'web-record-collision'];
  const review = await createController().assess_requirements({ ...p.request, deriveWeb: true });
  assert.equal(review.readyForReview, false);
  assert.deepEqual(review.questions.map(q => q.key), keys);
  assert.deepEqual(review.webMapping.recordReview.map(q => q.source), ['prd-1', 'prd-3', 'prd-4', 'prd-1']);
  assert.deepEqual(review.questions.map(q => q.id), review.webMapping.clarifications.map(c => c.id));
  const audit = map(p, { auditRecords: true });
  assert.deepEqual(audit.webMapping.recordReview, review.webMapping.recordReview);
  assert.deepEqual(audit.preparedBrief, before);
  assert.deepEqual(p.brief, before);
  const original = prepareWebBrief(p.brief, p.request.productMarkdown, { ...run, protocolVersion: 31 });
  assert.ok(!original.webMapping.recordReview);
  assert.deepEqual(original.preparedBrief, before);
});

test('click defaults and unlinked statements cannot decide how same-name records behave', () => {
  const p = recordProject();
  replaceClause(p, 1, 'Choosing an entry from Search history restores the saved day.');
  p.journey.steps[11].source = 'prd-1';
  replaceClause(p, 3, 'Keep distinct intentional interactions separate.');
  replaceClause(p, 4, 'Records with the same title may coexist.');
  p.brief.assurance.links.at(-1).targets = ['reading.duplicates'];
  const results = () => map(p).webMapping.recordReview?.map(q => q.key);
  assert.deepEqual(results(), ['web-record-collision']);
  replaceClause(p, 3, 'Events with the same title on different days coexist.');
  assert.equal(results(), undefined);
  replaceClause(p, 3, 'Each save is independent.');
  p.reading.decisions['web-record-collision'] = { source: 'confirmed', value: 'Store both.' };
  assert.equal(results(), undefined);
  p.reading.decisions['web-record-collision'].source = 'default';
  assert.throws(() => map(p), /交互规格/);
});

test('a precise empty message authorizes exactly one repeat and survives another mapping pass', async () => {
  const p = recordProject();
  p.journey.steps.pop();
  p.journey.steps.splice(18, 1);
  replaceClause(p, 4, 'After reload, "Saved events" still shows "No saved events".');
  const review = await createController().assess_requirements({ ...p.request, deriveWeb: true });
  assert.equal(review.readyForReview, true);
  assert.deepEqual(review.webMapping.derived, [
    { feature: 'reading', source: 'prd-4', journey: 'saved-events', action: 'reload' },
  ]);
  assert.deepEqual(review.webCoverage.journeys[0].reloads, [{ step: 21, repeat: 1, source: 'prd-4' }]);
  assert.equal(p.journey.steps.at(-1).action, 'records');
  const again = map({ ...p, brief: review.preparedBrief });
  assert.deepEqual(again.preparedBrief, review.preparedBrief);
  assert.deepEqual(again.webMapping.derived, []);
  assert.ok(!again.webMapping.recordReview);
  replaceClause(p, 4, 'After reload, "Saved events" still shows "Saved".');
  const mismatched = map(p);
  assert.deepEqual(mismatched.webMapping.derived, []);
  assert.equal(mismatched.webMapping.recordReview[0].key, 'web-record-reload');
});

function savedField() {
  const p = recordProject();
  p.reading.page.controls = p.reading.page.controls.filter(c => ['title', 'save'].includes(c.key));
  p.reading.page.controls[0].names = { 'zh-CN': '标题' };
  for (const control of p.detail.page.controls) delete control.critical;
  p.journey.locale = 'zh-CN';
  delete p.journey.records;
  p.journey.steps = [p.journey.steps[0], p.journey.steps[4], { ...p.journey.steps[0], action: 'value' }];
  replaceClause(p, 1, '保存输入内容。');
  replaceClause(p, 4, '刷新页面后，“标题”输入框仍保留已保存的值。');
  return p;
}

test('infer field retention only with a unique matching local write, click and comparison', () => {
  const p = savedField();
  const result = map(p);
  assert.equal(result.webMapping.derived[0].action, 'reload');
  const [path] = inspectRequirements(result.preparedBrief, run).webJourneys;
  assert.deepEqual(path.steps.at(-1), { ...path.steps[2], restoredFrom: 3 });
  for (const edit of [
    ({ journey }) => { journey.steps.at(-1).value = 'Other'; },
    ({ journey }) => { journey.steps.splice(1, 1); },
    ({ journey }) => { journey.preview = true; },
    ({ reading, journey }) => { reading.page.journeys.push({ ...journey, id: 'second' }); },
    ({ journey }) => { journey.locale = 'en'; },
  ]) {
    const changed = savedField();
    edit(changed);
    const { webMapping } = map(changed);
    assert.deepEqual(webMapping.derived, []);
    assert.equal(webMapping.recordReview[0].key, 'web-record-reload');
  }
  assert.deepEqual(map(p, { ambiguousFeatures: new Set(['reading']) }).webMapping.derived, []);
  replaceClause(p, 4, '不要在刷新页面后保留输入值。');
  assert.ok(!map(p).webMapping.recordReview);
  replaceClause(p, 4, '刷新页面后，“标题”输入框仍保留已保存的值。');
  const unchanged = prepareWebBrief({ ...p.brief, changedFlowIds: [] }, p.request.productMarkdown, { ...run, mode: 'incremental' });
  assert.deepEqual(unchanged.preparedBrief.flows, p.brief.flows);
});

test('decision evidence requires the exact linked clause and independent postconditions', () => {
  const { reading, brief, acceptance } = recordProject();
  for (const kind of ['recall', 'reload', 'clear', 'collision']) {
    reading.decisions['web-record-' + kind] = { source: 'confirmed', value: 'Keep both original dates.' };
  }
  const report = () => traceRequirements(brief, run, acceptance);
  assert.deepEqual(report().rows[0].ruleCoverage.linked, {});
  brief.assurance.links[2].targets.push('reading.web-record-recall');
  brief.assurance.links[4].targets.push('reading.web-record-reload', 'reading.web-record-clear', 'reading.web-record-collision');
  const verified = report();
  const { linked, missing } = verified.rows[0].ruleCoverage;
  assert.deepEqual(linked['decision:web-record-recall'], ['web:saved-events:13', 'web:saved-events:14']);
  assert.deepEqual(linked['decision:web-record-reload'], ['web:saved-events:20', 'web:saved-events:24']);
  assert.ok(missing.includes('decision:web-record-clear') && missing.includes('decision:web-record-collision'));
  const plan = compileScenarios(run, brief, verified, acceptance);
  assert.deepEqual(plan.scenarios.find(s => s.input.journey).rules, ['decision:web-record-recall', 'decision:web-record-reload']);
});

test('a reused PRD number cannot authorize stale empty text, a different field or a removed reload', async () => {
  const p = recordProject();
  p.journey.steps.splice(18, 1);
  p.journey.steps.pop();
  replaceClause(p, 4, 'After reload, "Saved events" still shows "No saved events".');
  const controller = createController();
  const result = await controller.assess_requirements({ ...p.request, deriveWeb: true });
  const prepared = { ...p.request, brief: result.preparedBrief };
  assert.equal((await controller.assess_requirements(prepared)).digest, result.digest);
  for (const change of [
    r => { r.productMarkdown = r.productMarkdown.replace('No saved events', 'History is empty'); },
    r => { r.productMarkdown = r.productMarkdown.replace('"Saved events"', '"Other events"'); },
    (_, steps) => { steps.pop(); },
    (_, steps) => { steps.at(-2).empty = 'Nothing saved'; },
    (_, steps) => { steps.at(-1).source = 'prd-1'; },
    (_, steps) => { steps.splice(18, 0, steps.at(-1)); },
  ]) {
    const next = structuredClone(prepared);
    change(next, next.brief.flows[0].features[0].page.journeys[0].steps);
    await assert.rejects(controller.assess_requirements(next), /repeated after reload/, String(change));
  }
  const updated = { ...prepared, productMarkdown: prepared.productMarkdown.replace('No saved events', 'Not saved') };
  const checked = await controller.assess_requirements({ ...updated, deriveWeb: true });
  assert.deepEqual(checked.questions.map(q => q.key), ['web-record-reload']);
  assert.equal(checked.readyForReview, false);
});

test('a repeat block may cover multiple fields, but values must originate before a local save', async () => {
  const p = savedField();
  const { steps } = p.journey;
  p.reading.page.controls.push({ key: 'other', name: 'Other', role: 'textbox', state: 'ready' });
  steps.splice(1, 0, { ...steps[0], control: 'other', value: 'New' });
  steps.push({ ...steps.at(-1), control: 'other', value: 'New' });
  steps.push({ feature: 'reading', control: 'other', action: 'reload', source: 'prd-4', repeat: 2 });
  const controller = createController();
  assert.equal((await controller.assess_requirements(p.request)).readyForReview, true);
  steps.at(-1).repeat = 1;
  await assert.rejects(controller.assess_requirements(p.request), /repeated after reload/);
  const captured = savedField();
  const save = captured.journey.steps;
  save.splice(1, 0, { feature: 'reading', control: 'title', action: 'capture', as: 'original', read: 'value' });
  save[3] = { feature: 'reading', control: 'title', action: 'assert', read: 'value', expect: { sameAs: 'original' }, source: 'prd-1' };
  assert.equal(map(captured).webMapping.derived[0].action, 'reload');
  [save[1], save[2]] = [save[2], save[1]];
  assert.deepEqual(map(captured).webMapping.derived, []);
  save[1].feature = 'other';
  assert.deepEqual(map(captured).webMapping.derived, []);
});

test('an unrelated status message is not interpreted as an empty collection', async () => {
  const p = savedField();
  replaceClause(p, 4, 'After reload, "Summary" still shows "Total".');
  const result = await createController().assess_requirements({ ...p.request, deriveWeb: true });
  assert.equal(result.readyForReview, true);
  assert.equal(result.webMapping.recordReview, undefined);
  assert.deepEqual(result.webMapping.derived, []);
});
