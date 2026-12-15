import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createController } from '../lib/engine.mjs';
import { analyzeTable, requireTableAnswer } from '../lib/decision-tables.mjs';
import { assessConfirmedSpec } from '../lib/confirmed-spec.mjs';
import { nextDecisionRound } from '../lib/requirement-discovery.mjs';
import { inspectRequirements } from '../lib/requirements.mjs';
import { optionProject, optionRun as run } from '../test-support/option-project.mjs';

const assess = request => createController().assess_requirements(request);
test('v30 enumerates the declared domain, including discounts and explicit absence', async () => {
  const { table, request } = optionProject();
  const review = await assess(request);
  assert(review.readyForReview);
  assert.deepEqual(review.decisionTables, [{ feature: 'options', inputs: ['rush', 'wrap'], outputs: ['packing','total'],
    combinations: 4, unique: 4, issues: [], columns: { ...table.inputs, ...table.outputs },
    cases: table.rows }]);
  const first = analyzeTable(table, 'options');
  assert.deepEqual(first.cases.map(c => c.then.total), [1000,1500,1200,1600]);
  table.rows.reverse();
  assert.deepEqual(analyzeTable(table, 'options').cases, first.cases);
  table.rows[0].then.total += 1;
  assert.notEqual((await assess(request)).digest, review.digest);
  assert.equal(review.webOutcomes.compared.length, 0);
});

test('missing combinations are stable review blockers and cannot be waived by editing prose', async () => {
  const { table, feature, brief, request } = optionProject();
  const last = table.rows.pop();
  const draft = structuredClone(brief);
  const review = await assess(request);
  const [q] = review.questions;
  assert(!review.readyForReview && !review.digest && review.pending === 1);
  assert.match(q.text, /加急.*选中.*礼品包装.*选中.*合计/);
  assert.equal(review.decisionTables[0].issues[0].kind, 'gap');
  assert.throws(() => assessConfirmedSpec(request, { ...run, idea: request.idea }), /还没有规则/);
  table.rows.reverse();
  feature.decisions[q.key] = { source: 'confirmed', value: 'Both cost CNY 16.' };
  const blocked = await assess(request);
  assert.deepEqual(blocked.questions, [q]);
  assert.equal(blocked.rows[0].required - blocked.rows[0].resolved, 1);
  assert.throws(() => requireTableAnswer(draft, brief, q), /Resolve/);
  assert.throws(() => requireTableAnswer(draft, { assurance: { rules: [] } }, q), /Preserve/);
  table.rows.push(last);
  requireTableAnswer(draft, brief, q);
  brief.assurance.links[0].targets.push('options.' + q.key);
  assert((await assess(request)).readyForReview);
  const answered = { ...run, idea: request.idea, conversation: [{ questions: [q],
    answers: [{ id: q.id, answer: 'Both cost CNY 16.' }] }] };
  brief.assurance.links.push({ source: 'r1-a1-1', targets: ['options.' + q.key] });
  assert.throws(() => assessConfirmedSpec(request, answered), /latest answer/);
  last.sources.push('r1-a1-1');
  assert(assessConfirmedSpec(request, answered).review.digest);
});

test('an omitted condition can overlap, contradict or leave a result undefined', async () => {
  const { table, request } = optionProject();
  table.rows = [{ sources: ['prd-2'], when: { rush: false }, then: { total: 1000, packing: null } },
    { sources: ['prd-3'], when: { wrap: false }, then: { total: 1500, packing: null } }];
  const first = await assess(request);
  assert.deepEqual(first.decisionTables[0].issues, [
    { when: { rush: false, wrap: false }, kind: 'conflict', rows: [1,2], fields: ['total'] },
    { when: { rush: true, wrap: true }, kind: 'gap', rows: [], fields: ['packing','total'] },
  ]);
  table.rows[1].then.total = 1000;
  assert.equal((await assess(request)).decisionTables[0].issues[0].kind, 'overlap');
  delete table.rows[1].then.packing;
  const partial = await assess(request);
  assert.equal(partial.decisionTables[0].unique, 1);
  assert.equal(partial.decisionTables[0].issues[1].kind, 'incomplete');
  assert.equal(partial.pending, 3);
  const next = nextDecisionRound({ ...run, conversation: [{ answers: [{ id: partial.questions[0].id, answer: 'Resolve the overlap' }] }],
    requirementsDraft: request.brief, requirements: partial });
  assert.deepEqual(next.questions.map(q => q.id), partial.questions.slice(1).map(q => q.id));
});

test('invalid columns, value types, references, out-of-scope rules and older protocols fail closed', () => {
  for (const [edit, message] of [
    [t => { t.inputs.other = t.inputs.extra = { initial: true }; }, /dimensions/],
    [t => { t.inputs.total = { initial: false }; }, /distinct/],
    [t => { t.rows[0].when.warp = false; }, /unknown condition/],
    [t => { t.rows[0].then.typo = 100; }, /unknown output/],
    [t => { t.rows[0].then.total = Number.MAX_SAFE_INTEGER + 1; }, /total/],
    [t => { t.rows[0].then.total = false; }, /invalid amount/],
    [t => { t.rows[0].then.total = null; }, /invalid amount/],
    [t => { t.outputs.total = { type: 'text' }; }, /invalid text/],
    [t => { t.rows[0].sources.push('prd-2'); }, /duplicate source/],
    [t => { t.rows[0].sources = ['prd-99']; }, /source must be linked/],
    [t => { t.source = 'prd-8'; }, /source must be linked/],
    [t => { t.rows[0].estimate = 0; }, /Unrecognized/],
  ]) {
    const { brief, table } = optionProject();
    edit(table);
    assert.throws(() => inspectRequirements(brief, run), message);
  }
  const { brief } = optionProject();
  assert.throws(() => inspectRequirements(brief, { ...run, protocolVersion: 29 }), /v30/);
  assert.throws(() => inspectRequirements({ ...brief, changedFlowIds: [] }, { ...run, mode: 'incremental' }), /unchanged/);
  brief.assurance.links[1].targets = ['options-extra'];
  assert.throws(() => inspectRequirements(brief, run), /source must be linked/);
});

test('all subsets of the three-switch truth table produce exactly the omitted assignments', () => {
  const flags = ['a','b','c'];
  const inputs = Object.fromEntries(flags.map(k => [k, { initial: false }]));
  const outputs = { enabled: { type: 'boolean' } };
  const universe = Array.from({ length: 8 }, (_, i) => ({ sources: ['prd-1'],
    when: { a: [1,3,5,7].includes(i), b: [2,3,6,7].includes(i), c: i >= 4 }, then: { enabled: i === 3 } }));
  for (let subset = 0; subset < 256; subset++) {
    const rows = universe.filter((_, i) => subset & (1 << i));
    const { summary, cases } = analyzeTable({ source: 'prd-1', inputs, outputs, rows }, 'permissions');
    assert.equal(cases.length, rows.length);
    assert.deepEqual(summary.issues.map(i => i.when), universe.filter(r => !rows.includes(r)).map(r => r.when));
  }
});

function quotedOptions() {
  const project = optionProject();
  for (const row of project.table.rows) {
    row.amountOrder = row.then.packing === null ? ['total'] : ['total', 'packing'];
  }
  return project;
}

test('a consistent price table must still agree with every declared amount in the linked prose', async () => {
  const { request, table } = quotedOptions();
  const good = await assess(request);
  assert(good.readyForReview);
  assert.deepEqual(good.decisionTables[0].cases[3].amountOrder, ['total', 'packing']);
  const last = table.rows.at(-1);
  last.then.total++;
  assert.equal(analyzeTable(table, 'options').summary.unique, 4);
  await assert.rejects(assess(request), /options row 4 at prd-5 total must match quoted CNY amount 1/);
  assert.throws(() => assessConfirmedSpec(request, { ...run, idea: request.idea }), /prd-5 total/);
  last.then.total--;
  last.amountOrder.reverse();
  await assert.rejects(assess(request), /prd-5 packing/);
  last.amountOrder.reverse();
  last.sources.unshift('prd-4');
  await assert.rejects(assess(request), /prd-4 total/);
  last.sources.shift();
  request.productMarkdown = request.productMarkdown.replace('CNY 1 for', '¥1.01 for');
  await assert.rejects(assess(request), /prd-5 packing/);
  last.then.packing = 101;
  const fresh = await assess(request);
  assert(fresh.readyForReview);
  assert.notEqual(fresh.digest, good.digest);
});

test('ordered monetary citations handle exact money, skip bare quantities and reject partial numbers', async () => {
  const { request, table } = quotedOptions();
  const quote = text => ({ ...request, productMarkdown: request.productMarkdown.replace('CNY 10.', text) });
  for (const text of ['CNY 10.00.', '2 items for ￥10.0。', '单人合计¥10元。', '¥10, with 3 remaining.']) {
    assert((await assess(quote(text))).readyForReview, text);
  }
  for (const invalid of ['CNY 10.001','¥1,0','CNY 10 000','¥10.00.25','¥10e3','¥10–20','¥10万',
    '¥10%', '¥10/月 ¥1', '¥10.00, ¥0', 'USD 10', '€10', 'US$10', '-¥10', '− ¥10', '10', 'CNY 90071992547409.93']) {
    await assert.rejects(assess(quote(invalid)), /row 1 at prd-2/, invalid);
  }
  table.rows[0].then.total = -123456;
  assert((await assess(quote('折扣 -CNY 1,234.56。'))).readyForReview);
  table.rows[0].then.total = 0;
  assert((await assess(quote('¥0'))).readyForReview);
  table.outputs.total.currency = 'EUR';
  const euros = { ...request, productMarkdown: request.productMarkdown
    .replace('CNY 10', 'EUR 0').replace('CNY 15','€15').replace('CNY 12','€12').replace('CNY 16','EUR 16') };
  assert((await assess(euros)).readyForReview);
});

test('ordered citations cannot omit monetary cells, duplicate them or fill an unanswered choice', async () => {
  for (const order of [['total'], ['total', 'total'], ['total', 'packing', 'unknown']]) {
    const { table, request } = quotedOptions();
    table.rows[3].amountOrder = order;
    await assert.rejects(assess(request), /amountOrder/);
  }
  const { table, request } = quotedOptions();
  table.rows[0].amountOrder.push('packing');
  await assert.rejects(assess(request), /amountOrder/);
  table.rows[0].amountOrder.pop();
  delete table.rows[3].then.packing;
  const pending = await assess(request);
  assert(!pending.readyForReview && !pending.digest);
  assert.equal(pending.decisionTables[0].issues[0].kind, 'incomplete');
});
