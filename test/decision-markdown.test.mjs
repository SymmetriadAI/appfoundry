import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createController } from '../lib/engine.mjs';
import { sourceLedger } from '../lib/assurance.mjs';
import { assessConfirmedSpec } from '../lib/confirmed-spec.mjs';
import { prepareWebBrief } from '../lib/web-mapping.mjs';
import { withDraftPreflight } from '../lib/draft-preflight.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { prepareStageContext } from '../lib/stage-context.mjs';
import { finishDiscovery } from '../lib/requirement-discovery.mjs';
import { compileScenarios } from '../lib/scenario-plan.mjs';
import { summarizeScenarios } from '../lib/scenario-checks.mjs';
import { bindOptionDetails, optionProject, optionRun as run } from '../test-support/option-project.mjs';

const en = `Fee table "Fees"
| [ ] Rush | [ ] Wrap | CNY Total | optional CNY Wrap |
| --- | --- | --- | --- |
| no | no | 10.00 | - |
| yes | no | 15 | - |
| no | yes | 12 | 2 |
| yes | yes | 16 | 1 |`;
const zh = `费用决策表「费用明细」
| [x] 加急 | [ ] 包装 | CNY 合计 | 可选 CNY 包装费 |
| --- | --- | --- | --- |
| 否 | 否 | 10.00 | - |
| 是 | 否 | 15 | - |
| 否 | 是 | 12 | 2 |
| 是 | 是 | 16 | 1 |`;

function example(productMarkdown = en) {
  const { brief, rule, request } = optionProject();
  delete rule.decisionTable;
  brief.assurance.links = sourceLedger(request, productMarkdown).map(({ id }) => ({ source: id, targets: ['options'] }));
  return { ...request, productMarkdown, deriveWeb: true };
}
const assess = request => createController().assess_requirements(request);
const table = brief => brief.assurance.rules[0].decisionTable;
const page = brief => brief.flows[0].features[0].page;

test('direct Markdown import preserves decimals, explicit absence, initial values, scopes and ledger rows', async () => {
  for (const [markdown, locale, total] of [[en, 'en', 'Total'], [zh, 'zh-CN', '合计']]) {
    const request = example(markdown);
    const before = structuredClone(request);
    request.brief.assurance.links.reverse();
    const review = await assess(request);
    assert(review.readyForReview);
    const { preparedBrief, webMapping } = review;
    assert.deepEqual(webMapping.derived.map(d => d.source), ['prd-1', 'prd-2', 'prd-2']);
    assert.equal(table(preparedBrief).source, 'prd-2');
    assert.equal(table(request.brief), undefined);
    assert.equal(table(preparedBrief).web.locale, locale);
    assert.deepEqual(table(preparedBrief).rows.map(row => row.sources), [['prd-4'],['prd-5'],['prd-6'],['prd-7']]);
    assert.deepEqual(review.decisionTables[0].web.directions, 8);
    const first = inspectRequirements(preparedBrief, run).webJourneys[0];
    assert.deepEqual(first.steps.filter(s => s.label === total).map(s => s.expected).sort(),
      locale === 'en' ? [1000,1000,1200,1500,1600] : [1000,1200,1500,1500,1600]);
    assert(first.steps.some(s => s.expected === null));
    assert.deepEqual(prepareWebBrief(preparedBrief, markdown, run).preparedBrief, preparedBrief);
    assert.deepEqual((await assess(before)).preparedBrief.assurance.rules, preparedBrief.assurance.rules);
    const signed = await assess({ ...request, brief: preparedBrief, deriveWeb: false });
    assert.equal(signed.digest, review.digest);
  }
});

test('a blank amount asks about that exact row and an explicit answer follows its resolved cell', async () => {
  const incomplete = example(en.replace('16 | 1', ' | 1'));
  const pending = await assess(incomplete);
  assert(!pending.readyForReview && !pending.digest);
  const [q] = pending.questions;
  assert.match(q.text, /Rush.*Wrap.*Total/);
  assert.equal(pending.decisionTables[0].issues[0].kind, 'incomplete');
  assert(!pending.decisionTables[0].web);
  const resolved = example();
  const { brief, productMarkdown, idea } = resolved;
  const next = { ...run, idea, conversation: [{ questions: [q], answers: [{ id: q.id, answer: 'CNY 16' }] }] };
  brief.flows[0].features[0].decisions[q.key] = { source: 'confirmed', value: 'CNY 16' };
  brief.assurance.links.push({ source: 'r1-a1-1', targets: ['options.' + q.key] });
  const { preparedBrief } = prepareWebBrief(brief, productMarkdown, next);
  assert.deepEqual(table(preparedBrief).rows.map(r => r.sources.length), [1,1,1,2]);
  const accepted = assessConfirmedSpec({ brief: preparedBrief, productMarkdown }, next);
  assert(accepted.review.digest);
  table(preparedBrief).rows[3].sources.pop();
  assert.throws(() => assessConfirmedSpec({ brief: preparedBrief, productMarkdown }, next), /derive and review/);
});

test('the approval path rejects dropped tables, outdated prices and silent remapping', async () => {
  const request = example();
  const { preparedBrief } = await assess(request);
  await assert.rejects(assess({ ...request, deriveWeb: false }), /derive and review/);
  for (const deriveWeb of [true, false]) {
    const stale = { ...request, brief: preparedBrief, productMarkdown: en.replace('16 |', '16.01 |'), deriveWeb };
    await assert.rejects(assess(stale), /PRODUCT\.md/);
  }
  const edited = structuredClone(preparedBrief);
  page(edited).controls[0].name = 'Unrelated';
  await assert.rejects(assess({ ...request, brief: edited, deriveWeb: false }), /derive and review/);
  const raw = example();
  raw.brief.assurance.rules[0].decisionTable = optionProject().table;
  await assert.rejects(assess(raw), /differs/);
});

test('a reviewed panel inspection survives a fresh read of the price table with its own source', async () => {
  const details = bindOptionDetails();
  const request = example(en + '\n' + details.request.productMarkdown.split('\n').at(-2));
  const { preparedBrief } = await assess(request);
  const spec = table(preparedBrief);
  page(preparedBrief).states.push('details');
  page(preparedBrief).controls.push(...details.feature.page.controls.slice(-2));
  const key = label => Object.keys(spec.inputs).find(k => spec.inputs[k].label === label);
  spec.web.inspections = [{ id: 'review-fees', source: 'prd-8', changes: [key('Rush'), key('Wrap')],
    trigger: 'open', panel: 'panel', outputs: Object.keys(spec.outputs) }];
  const fresh = await assess({ ...request, brief: preparedBrief });
  assert(fresh.readyForReview);
  assert.deepEqual(fresh.preparedBrief, preparedBrief);
  assert.deepEqual(fresh.decisionTables[0].web.inspections, ['review-fees']);
  assert.deepEqual(fresh.webCoverage.journeys.at(-1).observations.slice(-2).map(o => o.source), ['prd-8', 'prd-8']);
  spec.web.inspections[0].source = 'prd-9';
  await assert.rejects(assess({ ...request, brief: preparedBrief }), /source must be linked/);
});

test('avoid guessing an ambiguous scope, silently borrowing a row or treating ordinary tables as rules', async () => {
  const request = example();
  const scope = page(request.brief);
  scope.controls = ['A','B'].map((name,i) => ({ role: 'checkbox', state: 'ready', key: 'pick-' + i,
    name: 'Rush', within: { role: 'group', name } }));
  const pending = await assess(request);
  assert.deepEqual(pending.questions.map(q => q.key), ['web-fee-scope']);
  assert.deepEqual(pending.webMapping.derived, []);
  assert(!pending.decisionTables[0].web);
  const copy = structuredClone(request.brief);
  copy.assurance.links.at(-1).targets.push('another');
  await assert.rejects(assess({ ...request, brief: copy }), /one fee table owner/);
  copy.assurance.links.at(-1).targets = ['another'];
  await assert.rejects(assess({ ...request, brief: copy }), /changed fee table owner/);
  const old = prepareWebBrief(example().brief, en, { ...run, protocolVersion: 29 });
  assert(!table(old.preparedBrief));
  const plain = example(en.replace('Fee table "Fees"', 'Price examples'));
  assert(!table((await assess(plain)).preparedBrief));
});

test('wildcards expose overlaps, invalid formats cannot masquerade as missing fees', async () => {
  const overlap = await assess(example(en.replace('yes | yes', 'yes | *')));
  assert.equal(overlap.decisionTables[0].issues[0].kind, 'conflict');
  const changed = await assess(example(en.replace('16 |', '16.01 |')));
  assert(Object.values(table(changed.preparedBrief).rows.at(-1).then).includes(1601));
  for (const [from, to, issue] of [
    ['16 |', '16.001 |', /invalid CNY/], ['16 |', '- |', /invalid CNY/],
    ['16 |', '10000000000000000 |', /invalid CNY/], ['[ ] Wrap', '[ ] Rush', /duplicate/],
    ['[ ] Wrap', 'Wrap', /checkbox/], ['yes | yes', 'yes | ', /expected yes/],
    ['"Fees"', '"Fees', /malformed fee table title/],
    ['Rush', '<script>', /public label/], ['--- | ---', '--- | --', /separator/],
    ['yes | yes', 'yes', /matching width/],
  ]) await assert.rejects(assess(example(en.replace(from, to))), issue);
});

test('the bundled discovery helper and the API produce the same missing-combination question', async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'af-fee-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const request = example(zh.split('\n').slice(0,-1).join('\n'));
  const review = await assess(request);
  assert.equal(review.decisionTables[0].issues[0].kind, 'gap');
  await withDraftPreflight(cwd, { ...run, idea: request.idea }, undefined, async () => {
    await writeFile(join(cwd, '.appfoundry/brief.json'), JSON.stringify(request.brief));
    await writeFile(join(cwd, '.appfoundry/PRODUCT.md'), request.productMarkdown);
    const check = (...args) => JSON.parse(execFileSync(process.execPath, ['.appfoundry/check-draft.mjs', ...args], { cwd }));
    assert.deepEqual(check('--web-mapping').preparedBrief, review.preparedBrief);
    assert.deepEqual(check(), { pending: review.questions, decisionTables: review.decisionTables });
  });
});

test('a discovery answer binds to the two real checks of the resolved combination through plan sealing', async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'af-option-review-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=AppFoundry Test', '-c', 'user.email=test@example.org',
    'commit', '--no-gpg-sign', '--allow-empty', '-m', 'test(discovery): start an isolated review');
  await mkdir(join(cwd, '.appfoundry'));
  const draft = markdown => {
    const input = example(markdown);
    const rule = input.brief.assurance.rules[0];
    rule.facts = { estimate: true };
    rule.exceptions[0].facts = { retained: true, feedback: 'retry' };
    rule.journeys = [{ id: 'undo', actor: 'buyer', given: ['wrap'], event: 'wrap', outcome: 'accept',
      effects: {}, facts: { selected: false } }];
    rule.checks = { failure: ['edge:1:retained'], duplicates: ['journey:undo:selected'], 'risk-feedback': ['edge:1:feedback'] };
    return input;
  };
  const write = async ({ brief, productMarkdown }) => {
    await writeFile(join(cwd, '.appfoundry/brief.json'), JSON.stringify(brief));
    await writeFile(join(cwd, '.appfoundry/PRODUCT.md'), productMarkdown);
  };
  const first = draft(en.split('\n').slice(0,-1).join('\n'));
  await write(first);
  const initial = { ...run, idea: first.idea, conversation: [] };
  const context = { cwd, run: initial, discoveryRepairs: 0 };
  const waiting = await finishDiscovery(context, {}, assert.fail, assert.fail);
  const [question] = waiting.questions;
  assert.equal(waiting.requirements.pending, 1);
  assert.match(question.text, /Rush.*Wrap/);
  assert(!waiting.requirementsReview);
  const next = { ...initial, requirementsDraft: waiting.requirementsDraft, requirements: waiting.requirements,
    conversation: [{ questions: waiting.questions, answers: [{ id: question.id, answer: 'Total CNY 16 including CNY 1 for wrapping.' }] }] };
  const prepared = draft(en);
  const { key } = (await assess(first)).questions[0];
  prepared.brief.flows[0].features[0].decisions[key] = { source: 'confirmed', value: next.conversation[0].answers[0].answer };
  prepared.brief.assurance.links.push({ source: 'r1-a1-1', targets: ['options.' + key] });
  await write(prepared);
  await withDraftPreflight(cwd, next, undefined, async () => {
    const check = JSON.parse(execFileSync(process.execPath, ['.appfoundry/check-draft.mjs'], { cwd, stdio: 'pipe' }));
    assert.deepEqual(check.pending, []);
    assert.equal(check.decisionTables[0].unique, 4);
  });
  const reviewed = await finishDiscovery({ ...context, run: next }, {}, assert.fail, async (stage, review) => {
    assert.equal(stage, 'scope-review');
    assert.equal(review.sandbox, 'read-only');
    const checked = sourceLedger(next, en).map(s => s.id);
    return review.parseResponse({ summary: 'Reviewed the four explicitly priced combinations.', questions: [], checked, omissions: [] });
  });
  const brief = reviewed.requirementsDraft;
  const signed = assessConfirmedSpec({ brief, productMarkdown: en }, next);
  assert.equal(reviewed.requirementsReview.digest, signed.review.digest);
  const acceptance = optionProject().acceptance;
  const report = traceRequirements(brief, next, acceptance);
  const plan = compileScenarios(next, brief, report, acceptance);
  const label = 'decision:' + key;
  const selected = plan.scenarios.filter(s => s.rules?.includes(label));
  assert.deepEqual(selected.map(s => s.input.journey.id), ['table-options-1','table-options-2']);
  const refs = report.rows[0].ruleCoverage.linked[label];
  assert.equal(refs.length, 4);
  for (const ref of refs) {
    const [, id, number] = ref.split(':');
    const step = selected.find(s => s.input.journey.id === id).input.journey.steps[Number(number) - 1];
    assert.equal(step.source, 'prd-7');
    assert.equal(step.action, 'assert');
    assert([1600,100].includes(step.expected));
  }
  const [coverage] = summarizeScenarios([{ id: 'web', coverage: { layer: 'web-e2e', rows: selected } }],
    [{ kind: 'scenario', id: 'web', scenarios: { passed: [selected[0].id], failed: [selected[1].id] } }]);
  assert.deepEqual(coverage.rules, [{ id: 'options/' + label, expected: 2, passed: 1 }]);
  delete brief.assurance.rules[0].decisionTable.web;
  delete page(brief).controls;
  assert.throws(() => inspectRequirements(brief, next), /decision:table-/);
});

test('discovery, development and legacy workers receive only applicable guidance', async () => {
  const setup = async (stage, extra) => (await prepareStageContext({ stage, run: {
    ...run, idea: 'Compare different delivery options.', conversation: [], ...extra,
  } })).metadata;
  const current = await setup('discovery');
  assert.match(current.featureModel, /rule.decisionTable/);
  assert.match(current.featureModel, /Fee table/);
  assert.doesNotMatch((await setup('discovery', { platforms: ['mobile'] })).featureModel, /Fee table/);
  assert.doesNotMatch((await setup('discovery', { protocolVersion: 29 })).featureModel, /rule.decisionTable/);
  const requirements = await assess(example());
  const build = await setup('backend', { requirements });
  assert.match(build.decisionTables, /minor units/);
  assert.equal((await setup('backend', { requirements: { version: 2 } })).decisionTables, undefined);
});

const deltas = `Checking the "Rush" checkbox increases "Total" in the "Fees" region by CNY 5.
Checking the "Wrap" checkbox increases "Total" in the "Fees" region by CNY 2.`;
const deltasZh = `勾选“加急”复选框后，“费用明细”区域中的“合计”增加CNY 5。
勾选“包装”复选框后，“费用明细”区域中的“合计”增加CNY 2。`;

test('independent deltas on one total require a composition decision before approval', async () => {
  for (const text of [deltas, deltasZh]) {
    const request = example(text);
    const result = await assess(request);
    const [q] = result.questions;
    assert.equal(result.pending, 1);
    assert.match(q.key, /^web-combination-[a-f0-9]{16}$/);
    assert.match(q.text, text === deltas ? /Rush.*Wrap.*Total/ : /费用明细.*加急.*包装.*合计/);
    assert.equal(result.webMapping.clarifications[0].id, q.id);
    assert(!result.readyForReview && !result.decisionTables && !result.digest);
    assert.equal(result.webCoverage.journeys.length, 2);
    const reordered = await assess(example(text.split('\n').reverse().join('\n')));
    assert.deepEqual(reordered.questions, result.questions);
    const without = result.preparedBrief;
    const decisions = without.flows[0].features[0].decisions;
    delete decisions[q.key];
    assert.deepEqual(inspectRequirements(without, run).questions, [q]);
    decisions[q.key] = { source: 'default', value: 'Add both amounts.' };
    assert.deepEqual(inspectRequirements(without, run).questions, [q]);
    decisions[q.key] = { source: 'confirmed', value: 'Both options can be purchased.' };
    assert.throws(() => inspectRequirements(without, run), /bound decision table or an explicit option history/);
    const previous = { ...run, protocolVersion: 29 };
    const old = prepareWebBrief(request.brief, text, previous);
    assert.equal(inspectRequirements(old.preparedBrief, previous).questions.length, 0);
  }
});

test('a reviewed combination can discount the bundle but must agree with each standalone delta', async () => {
  const [q] = (await assess(example(deltas))).questions;
  const request = example(deltas + '\n' + en);
  const linked = request.brief;
  linked.flows[0].features[0].decisions[q.key] = { source: 'confirmed', value: 'Bundle cost is CNY 16 regardless of order.' };
  linked.assurance.links[0].targets.push('options.' + q.key);
  const result = await assess(request);
  assert(result.readyForReview);
  assert.equal(result.webCoverage.journeys.length, 4);
  const refs = result.rows[0].ruleCoverage.linked['decision:' + q.key];
  assert.equal(refs.length, 8);
  assert(refs.every(ref => ref.startsWith('web:table-options-')));
  assert.deepEqual(result.decisionTables[0].cases.map(c => Object.values(c.then)[0]), [1000,1500,1200,1600]);
  const mismatch = example(deltas + '\n' + en.replace('15 |', '15.01 |'));
  await assert.rejects(assess(mismatch), /Rush.*prd-1.*contradicts.*prd-6.*prd-7/);
  const initial = example(deltasZh + '\n' + zh);
  await assert.rejects(assess(initial), /加急.*contradicts/);
  const unknown = await assess(example(deltas + '\n' + en.split('\n').slice(0, -1).join('\n')));
  assert.equal(unknown.pending, 1);
  assert.match(unknown.questions[0].key, /^table-/);
});

test('separate regions, totals, currencies and ordinary checkbox labels do not imply a pricing interaction', async () => {
  const [rush, wrap] = deltas.split('\n');
  for (const other of [wrap.replace('"Fees"', '"Delivery"'), wrap.replace('"Total"', '"Tax"'),
    wrap.replace('CNY', 'USD'), 'Check the "Wrap" checkbox.']) {
    const result = await assess(example(rush + '\n' + other));
    assert(!result.questions.some(q => q.key.startsWith('web-combination-')));
  }
});

test('mutually exclusive options use an explicit history instead of a boolean table', async () => {
  const request = example(deltas);
  const [q] = (await assess(request)).questions;
  const rule = request.brief.assurance.rules[0];
  request.brief.flows[0].features[0].decisions[q.key] = { source: 'confirmed', value: 'Wrapping replaces rush delivery.' };
  request.idea = 'Selecting gift wrapping replaces rush delivery and vice versa.';
  request.brief.assurance.links[0].targets.push('options.' + q.key);
  rule.facts = { total: 1000 };
  rule.exceptions[0].facts = { retained: true, feedback: 'retry' };
  rule.journeys = [{ id: 'replace', actor: 'buyer', given: ['rush'], event: 'wrap', outcome: 'accept',
    effects: {}, facts: { rush: false, wrap: true, total: 1200 } }];
  rule.checks = { failure: ['edge:1:retained'], duplicates: ['journey:replace:wrap'],
    'risk-feedback': ['edge:1:feedback'], [q.key]: ['success:total'] };
  await assert.rejects(assess(request), /操作历史/);
  rule.checks[q.key] = ['journey:replace:rush','journey:replace:wrap','journey:replace:total'];
  const closed = await assess(request);
  assert(closed.readyForReview && !closed.decisionTables);
});
