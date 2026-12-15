import test from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../lib/engine.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { launchChromium } from '../lib/browser-host.mjs';
import { replayJourney } from '../lib/web-journey-runner.mjs';
import { prepareWebBrief } from '../lib/web-mapping.mjs';
import { inspectRequirements } from '../lib/requirements.mjs';
import { sourceLedger } from '../lib/assurance.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };

const config = { mode: 'new', platforms: ['web'], protocolVersion: 28 };
const en = 'The "Origin" textbox is initially editable. Checking the "Lounge" checkbox increases "Order total" in the "Charges" region by CNY 40.25.';
const zh = '“出发地”输入框初始只读。勾选“休息室”复选框后，“费用明细”区域中的“订单总额”增加CNY 40.25。';
const itemized = en.slice(0, -1) + ' and shows "Lounge fee" for the same amount.';
const idea = 'Check the selected service';
const feature = b => b.flows[0].features[0];
function project(productMarkdown) {
  const brief = structuredClone(example);
  const f = feature(brief);
  f.page.states = ['default'];
  f.kind = 'action';
  f.expected = productMarkdown;
  delete f.machine;
  f.decisions = { failure: { source: 'default', value: 'Keep the last result' },
    duplicates: { source: 'default', value: 'Process the request once' } };
  const { entity, access, exceptions } = brief.assurance.rules[0];
  brief.assurance.rules = [{ feature: f.id, entity, access, exceptions, effects: {} }];
  brief.assurance.links = sourceLedger({ idea }, productMarkdown).map(({ id: source }) => ({ source, targets: [f.id] }));
  return brief;
}

test('English and Chinese source clauses compile before design and are bound to the reviewed digest', async () => {
  for (const [productMarkdown, locale, editable, label] of [[en, 'en', true, 'Order total'], [zh, 'zh-CN', false, '订单总额']]) {
    const brief = project(productMarkdown);
    const assess = input => createController().assess_requirements({ ...config, idea, productMarkdown, brief: input, deriveWeb: true });
    const result = await assess(brief);
    assert.equal(result.readyForReview, true);
    assert.equal(feature(brief).page.controls, undefined);
    const compiled = inspectRequirements(result.preparedBrief, config);
    const path = compiled.webJourneys[0];
    assert.equal(path.locale, locale);
    assert.deepEqual(path.steps.map(s => s.action), ['assert', 'capture', 'check', 'assert']);
    assert.equal(path.steps[0].expected, editable);
    assert.equal(path.steps[0].source, 'prd-1');
    assert.equal(path.steps[3].source, 'prd-2');
    assert.equal(path.steps[3].expected, 4025);
    assert.equal(path.steps[3].label, label);
    assert.equal(path.steps[3].target.role, 'region');
    assert.equal(path.steps[3].expect.plus, path.steps[1].as);
    assert(!compiled.rows[0].scenarios.some(s => s.facts));
    const again = await assess(result.preparedBrief);
    assert.deepEqual(again.preparedBrief, result.preparedBrief);
    assert.equal(again.digest, result.digest);
    assert.equal(prepareWebBrief(brief, productMarkdown, { ...config, protocolVersion: 27 })
      .preparedBrief.assurance.rules[0].webFacts, undefined);
  }
});

test('missing edit mode, initial action or currency produces a targeted question even with unrelated probes', () => {
  for (const [text, key] of [
    ['Users can edit the "Origin" textbox.', 'web-edit-mode'],
    ['用户可以编辑“出发地”输入框。', 'web-edit-mode'],
    ['“出发地”输入框初始只读。', 'web-initial'],
    [en.replace('CNY 40.25', '¥40'), 'web-amount'],
    [zh.replace('CNY 40.25', '待定金额'), 'web-amount'],
    [en.replace('CNY 40.25', 'CNY 4.005'), 'web-amount'],
  ]) {
    const brief = project(text);
    const options = { probes: [{ feature: feature(brief).id, steps: ['A page', 'Click Save'], expected: 'Updated', source: 'prd-1' }] };
    const { preparedBrief, webMapping } = prepareWebBrief(brief, text, config, options);
    assert.equal(feature(preparedBrief).decisions[key].source, 'open');
    assert(webMapping.clarifications.some(q => q.key === key && !q.sources));
    assert(inspectRequirements(preparedBrief, config).questions.some(q => q.key === key));
    assert.equal(preparedBrief.assurance.rules[0].webFacts, undefined);
  }
});

test('derivation never uses an unlinked expectation or guesses among records, secrets and contradictory values', () => {
  const derive = (text, brief = project(text), options) => prepareWebBrief(brief, text, config, options).preparedBrief;
  for (const text of [en.replace('Checking', 'Never checking').split('. ').at(-1),
    zh.split('。')[1].replace('休息室', '密码'), 'No service selected.']) {
    const b = project(text);
    feature(b).expected = en;
    assert(!derive(text, b).assurance.rules[0].webFacts);
  }
  const ambiguous = project(en);
  assert(!derive(en, ambiguous, { ambiguousFeatures: new Set([feature(ambiguous).id]) }).assurance.rules[0].webFacts);
  const page = feature(ambiguous).page;
  page.controls = ['a', 'b'].map(key => ({ key, state: 'default', name: 'Lounge', role: 'checkbox', within: { role: 'group', name: key } }));
  assert.equal(feature(derive(en, ambiguous)).decisions['web-scope'].source, 'open');
  assert.throws(() => derive(en + ' The "Origin" textbox is initially read-only.'), /conflicting Web fact/);
  const generated = derive(en);
  const rules = generated.assurance.rules[0];
  const key = feature(generated).page.journeys[0].steps.at(-1).expect.fact;
  for (const [change, reason] of [
    [rule => { rule.webFacts[key].source = 'prd-1'; }, /source or currency/],
    [rule => { rule.webFacts[key].currency = 'USD'; }, /source or currency/],
    [rule => { rule.facts = { [key]: 4025 }; }, /ambiguous fact/],
    [rule => { rule.webFacts.stray = { source: 'prd-1', value: false }; }, /unused Web fact/],
  ]) {
    const input = structuredClone(generated);
    change(input.assurance.rules[0]);
    assert.throws(() => inspectRequirements(input, config), reason);
  }
  rules.webFacts[key].value = 9050;
  assert.throws(() => derive(en, generated), /conflicting Web fact/);
});

test('an explicit itemized charge binds both the increment and the line to one reviewed amount', async () => {
  const expanded = [
    [itemized, 'Lounge fee'],
    [zh.slice(0, -1) + '，并显示等额的“休息室费用”明细。', '休息室费用'],
  ];
  for (const [productMarkdown, label] of expanded) {
    const assess = brief => createController().assess_requirements({ ...config, idea, productMarkdown, brief, deriveWeb: true });
    const review = await assess(project(productMarkdown));
    assert(review.readyForReview);
    const { webJourneys: [path], webOutcomes } = inspectRequirements(review.preparedBrief, config);
    const [total, item] = path.steps.slice(-2);
    assert.deepEqual(webOutcomes.compared[0].checks.map(c => c.kind), ['delta', 'fact']);
    assert.equal(item.label, label);
    assert.notEqual(item.label, total.label);
    assert.equal(item.target.id, total.target.id);
    assert.equal(item.expected, 4025);
    assert.equal(item.source, total.source);
    assert.deepEqual(item.expect, { fact: total.expect.fact });
    assert.equal((await assess(review.preparedBrief)).digest, review.digest);
  }
  const ambiguous = expanded[0][0].replace('Lounge fee', 'Order total');
  const mapped = prepareWebBrief(project(ambiguous), ambiguous, config);
  assert(mapped.webMapping.clarifications.some(q => q.key === 'web-scope'));
  const other = expanded[0][0].replace('the same amount', 'a different amount');
  const uncertain = prepareWebBrief(project(other), other, config);
  assert.equal(uncertain.preparedBrief.assurance.rules[0].webFacts, undefined);
  assert(uncertain.webMapping.clarifications.some(q => q.key === 'web-amount'));
});

test('automatic price checks catch a wrong fee even when the displayed total is right',
  { skip: chromiumUnavailable, timeout: 20000 }, async t => {
    const review = await createController().assess_requirements({ ...config, idea, brief: project(itemized),
      productMarkdown: itemized, deriveWeb: true });
    assert(review.readyForReview);
    const [path] = inspectRequirements(review.preparedBrief, config).webJourneys;
    const browser = await launchChromium();
    t.after(() => browser.close());
    const tab = await browser.newPage();
    let line = '40.25';
    await tab.route('http://localhost/**', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body:
      '<label>Origin<input></label><label>Lounge<input type="checkbox" onchange="bill.textContent=\'CNY 60.25\';fee.hidden=false"></label>' +
      '<section aria-label="Charges"><div>Order total <strong id="bill">CNY 20.00</strong></div>' +
      '<div id="fee" hidden>Lounge fee <strong>CNY ' + line + '</strong></div></section>' }));
    const replay = async () => {
      await tab.goto('http://localhost/?run=sample');
      return replayJourney(tab, path);
    };
    assert.equal(await replay(), 5);
    line = '40.26';
    await assert.rejects(replay, error => error.journeyStep === 5 && error.observation === 'mismatch');
  });

const reversible = '"Basic" is initially selected, with "Budget" absent. Selecting "Advanced" reveals "Budget", while returning to "Basic" hides it.';
function modes(text = reversible, names = ['Basic', 'Advanced', 'Budget']) {
  const brief = project(text);
  const page = feature(brief).page;
  page.states.push('advanced');
  page.controls = names.map((name, i) => ({
    key: ['basic', 'expanded', 'budget'][i], name,
    role: i === 2 ? 'textbox' : 'radio', state: i === 2 ? 'advanced' : 'default',
  }));
  return brief;
}

test('linked default and return clauses derive a reversible comparison on confirmed controls', async () => {
  for (const [productMarkdown, names, locale] of [
    [reversible, undefined, 'en'],
    ['初始选中“基础”，“预算”不可见。选择“高级”后显示“预算”，切回“基础”后隐藏它。', ['基础', '高级', '预算'], 'zh-CN'],
  ]) {
    const original = modes(productMarkdown, names);
    const assess = brief => createController().assess_requirements({ ...config, idea, productMarkdown, brief, deriveWeb: true });
    const result = await assess(original);
    assert(result.readyForReview);
    assert.equal(feature(original).page.controls.length, 3);
    const [binding] = result.webMapping.derived;
    assert.equal(binding.source, 'prd-2');
    assert.equal(binding.absenceSource, 'prd-1');
    const [path] = result.webCoverage.journeys;
    assert.equal(path.locale, locale);
    assert.deepEqual(path.transitions.map(t => [t.step, t.change]), [[3, 'appeared'], [5, 'disappeared']]);
    assert.deepEqual(path.observations.map(o => [o.step, o.read]), [[1, 'checked'], [7, 'checked']]);
    assert.deepEqual(path.absences.map(a => a.step), [2, 6]);
    assert.equal((await assess(result.preparedBrief)).digest, result.digest);
  }
});

test('return checks require explicit evidence, two known choices and unique output ownership', () => {
  const map = (text, brief = modes(text)) => prepareWebBrief(brief, text, config);
  for (const text of [reversible.replace('absent', 'visible'), reversible.replace('hides it', 'may hide it'),
    reversible.replace('reveals "Budget"', 'reveals "Cost"'), reversible.replace('Basic', 'Other')]) {
    assert.equal(feature(map(text).preparedBrief).page.interaction, undefined);
  }
  const unlinked = modes();
  unlinked.assurance.links.find(l => l.source === 'prd-2').targets.push('other');
  assert.equal(feature(map(reversible, unlinked).preparedBrief).page.interaction, undefined);
  const missing = modes();
  feature(missing).page.controls.pop();
  assert(map(reversible, missing).webMapping.clarifications.some(q => q.key === 'web-scope'));
  const ambiguous = modes();
  const { controls } = feature(ambiguous).page;
  controls.push({ ...controls.at(-1), key: 'alternate', within: { role: 'form', name: 'Other' } });
  assert(map(reversible, ambiguous).webMapping.clarifications.some(q => q.key === 'web-scope'));
  const one = modes();
  feature(one).page.controls.shift();
  assert.equal(feature(map(reversible, one).preparedBrief).page.interaction, undefined);
  assert.equal(feature(prepareWebBrief(modes(), reversible, { ...config, protocolVersion: 27 }).preparedBrief)
    .page.interaction, undefined);
});
