import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createController } from '../lib/engine.mjs';
import { approvalDigest, compileAssurance, sourceLedger } from '../lib/assurance.mjs';
import { inspectRequirements } from '../lib/requirements.mjs';
import { materializeBrief, normalizeConfirmedSpec } from '../lib/confirmed-spec.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };
import sources from '../protocol/brief-v2.sources.json' with { type: 'json' };

function request() {
  return { ...sources, platforms: ['web'], mode: 'new', brief: structuredClone(example), revision: 1 };
}

const assess = input => createController().assess_requirements(input);

test('five formerly undetected omissions and contradictions prevent review', async () => {
  for (const [mutate, error] of [
    [(f, input) => { input.productMarkdown += '取消后必须给创建者发送邮件通知。'; }, /缺少 prd-4/],
    [f => { f.decisions.retention.value = '取消后立即删除所有文件与检查点。'; }, /保留策略/],
    [f => { f.machine.transitions[2].to = 'cancelled'; }, /绕过确认.*running.*confirm.*cancelled/],
    [f => f.page.states.shift(), /缺少页面状态 confirm-cancel/],
    [f => { f.decisions.permission = { source: 'fact', value: '所有访客均可取消。' }; }, /permission.*事实引用/],
  ]) {
    const input = request();
    mutate(input.brief.flows[0].features[0], input);
    await assert.rejects(assess(input), error);
    assert.throws(() => normalizeConfirmedSpec(input, input), error);
  }
});

test('direct source wording cannot silently invert retention, including negative statements', async () => {
  for (const text of ['不删除已有文件。', 'Do not delete existing files.']) {
    const input = request();
    input.productMarkdown = input.productMarkdown.replace('取消后保留文件与检查点，不允许恢复。', text);
    assert.equal((await assess(input)).readyForReview, true);
  }
  for (const text of ['取消后不保留文件。', 'Never keep the files.', 'Clear the folder and keep it empty on reload.']) {
    const input = request();
    input.productMarkdown = input.productMarkdown.replace('取消后保留文件与检查点，不允许恢复。', text);
    await assert.rejects(assess(input), /保留策略/);
  }
});

test('a waiver can explicitly negate 二次确认 without hiding a conflicting clause', async () => {
  const input = request();
  input.brief.assurance.rules[0].confirmation.via = null;
  input.brief.flows[0].features[0].decisions.confirmation.value = '无需确认，点击按钮直接执行。';
  input.productMarkdown = input.productMarkdown.replace('必须二次确认', '点击按钮直接执行，无需二次确认');
  await assert.rejects(assess(input), /免确认/);
  for (const waiver of ['无需二次确认', '不需二次确认', '不需要二次确认', '不必再次确认']) {
    input.idea = sources.idea.replace(/必须二次确认[^。]*/, waiver);
    assert.equal((await assess(input)).readyForReview, true);
  }
  input.productMarkdown = input.productMarkdown.replace('无需二次确认', '无需二次确认，但最后一步必须二次确认');
  await assert.rejects(assess(input), /免确认/);
});

test('finite decisions give every actor, event, terminal and rejection a test oracle', async () => {
  const input = request();
  const extra = structuredClone(input.brief.flows[0]);
  extra.id = 'browse';
  extra.audienceId = 'visitor';
  const visitor = extra.features[0];
  visitor.id = 'browse-run';
  input.brief.audiences.push({ ...input.brief.audiences[0], id: 'visitor' });
  input.brief.flows.push(extra);
  const model = input.brief.assurance;
  for (const link of model.links) link.targets.push(...link.targets.map(t => t.replace('cancel-run', 'browse-run')));
  model.rules.push({ ...structuredClone(model.rules[0]), feature: visitor.id, access: { operator: 'deny', visitor: 'allow' } });
  await assert.rejects(assess(input), /权限.*visitor/);
  model.rules[0].access.visitor = 'deny';
  const { scenarios, bindings, ledger } = await assess(input);
  const cases = scenarios['cancel-run'];
  assert.equal(cases.length, 2 * 4 * 4 + 2);
  assert.equal(ledger.length, 8);
  assert.equal(bindings.length, 10);
  assert.equal(cases.filter(c => c.outcome === 'deny').length, 16);
  assert.equal(cases.filter(c => c.to === 'cancelled' && c.outcome === 'accept').length, 1);
  assert.ok(cases.filter(c => c.outcome === 'deny' || c.outcome === 'reject')
    .every(c => c.from === c.to && !Object.keys(c.effects).length));
  assert.ok(cases.filter(c => c.from === 'delivered').every(c => c.to === 'delivered'));
});

test('mutating a critical rule, decision, coverage reference or effect prevents approval', async () => {
  for (const [alter, why] of [
    [a => a.rules.pop(), /缺少 cancel-run/],
    [a => a.links.pop(), /缺少 prd-3/],
    [a => a.links.push(a.links[0]), /重复/],
    [a => { a.links[1].targets = ['cancel-run']; }, /confirmation.*用户依据/],
    [a => { a.links[0].targets = ['unrelated']; }, /未知功能/],
    [a => { a.links[0] = { source: 'idea-1', supersededBy: 'prd-1' }; }, /真实回答/],
    [a => { a.rules[0].access.operator = 'deny'; }, /主角色/],
    [a => a.rules[0].exceptions.pop(), /异常结果.*2/],
    [a => { a.rules[0].confirmation.via = null; }, /免确认/],
    [a => { a.rules[0].observable['confirm-cancel'] = null; }, /单独可见/],
    [a => { a.rules[0].effects.files = 'remove'; }, /副作用冲突/],
    [(_, f) => { f.machine.transitions[2].effects = { files: 'remove' }; }, /拒绝操作/],
    [(_, f) => { f.machine.transitions[0].effects = { files: 'remove' }; }, /提前修改/],
    [(_, f) => { delete f.machine.transitions[3].effects; }, /未定义副作用/],
    [(_, f) => { f.decisions.permission.evidence = '任意用户'; }, /事实引用/],
    [(_, f) => { f.decisions.permission.value = '所有访客均可取消。'; }, /事实引用/],
  ]) {
    const input = request();
    alter(input.brief.assurance, input.brief.flows[0].features[0]);
    await assert.rejects(assess(input), why);
  }
});

test('approval and decision fingerprints bind actual input while surviving JSON object key ordering', async () => {
  const input = request();
  const before = await assess(input);
  const f = input.brief.flows[0].features[0];
  f.decisions = Object.fromEntries(Object.entries(f.decisions).reverse());
  assert.equal((await assess(input)).digest, before.digest);
  f.decisions.recovery.value = '不允许重开，须重新创建。';
  const changed = await assess(input);
  assert.notEqual(changed.digest, before.digest);
  const bindings = new Map(before.bindings.map(b => [b.target, b.digest]));
  assert.deepEqual(changed.bindings.filter(b => bindings.get(b.target) !== b.digest).map(b => b.target), ['cancel-run.recovery']);
  assert.notEqual(approvalDigest(input, input), approvalDigest(input, { ...input, idea: input.idea + '当前用户' }));
  assert.notEqual(approvalDigest(input, input), approvalDigest({ ...input, productMarkdown: '取消' }, input));
});

test('platform equivalents must exist in both directions and have consistent effects', async () => {
  const input = request();
  input.platforms.push('mobile');
  const mobile = structuredClone(input.brief.flows[0]);
  mobile.id = 'mobile-action';
  mobile.platform = 'mobile';
  mobile.features[0].id = 'mobile-cancel';
  input.brief.flows.push(mobile);
  const { rules, links } = input.brief.assurance;
  rules.push({ ...structuredClone(rules[0]), feature: 'mobile-cancel' });
  for (const link of links) link.targets.push(...link.targets.map(t => t.replace('cancel-run', 'mobile-cancel')));
  await assert.rejects(assess(input), /平台.*mobile/);
  rules[0].counterparts = { mobile: { feature: 'mobile-cancel' } };
  await assert.rejects(assess(input), /对应功能/);
  rules[1].counterparts = { web: { feature: 'cancel-run' } };
  assert.equal((await assess(input)).readyForReview, true);
  rules[1].effects.files = 'remove';
  await assert.rejects(assess(input), /对应功能/);
});

test('source ledger is rebuilt from the conversation, preserving earlier answers and supersession order', () => {
  const input = request();
  input.conversation = [{ answers: [{ id: 'files', answer: '改成删除文件。' }] },
    { answers: [{ id: 'files', answer: '还是保留文件。' }] }];
  const ledger = sourceLedger(input, input.productMarkdown);
  assert.deepEqual(ledger.slice(5, 7).map(({ id, questionId }) => [id, questionId]), [['r1-a1-1', 'files'], ['r2-a1-1', 'files']]);
  const compile = () => compileAssurance(input, input, inspectRequirements(input.brief, input));
  assert.throws(compile, /r1-a1-1/);
  const { links } = input.brief.assurance;
  links.push({ source: 'r1-a1-1', supersededBy: 'r2-a1-1' }, { source: 'r2-a1-1', targets: ['cancel-run.retention'] });
  assert.equal(compile().ledger.length, 10);
  links.at(-1).supersededBy = 'r1-a1-1';
  delete links.at(-1).targets;
  assert.throws(compile, /真实回答/);
});

test('incremental validation only recompiles affected rules and cannot reuse stale delta links', async () => {
  const input = request();
  input.mode = 'incremental';
  input.brief.changedFlowIds = [input.brief.flows[0].id];
  assert.equal((await assess(input)).requiresBaseline, true);
  const combined = materializeBrief(input.brief, example, input);
  assert.deepEqual(combined.assurance, input.brief.assurance);
  const delta = { version: 2, changedFlowIds: [], audiences: [], flows: [] };
  assert.equal(materializeBrief(delta, combined, input).assurance, undefined);
});
