import { createHash } from 'node:crypto';
import { analyzeTable } from './decision-tables.mjs';
import { assert } from './stage-files.mjs';

const clean = value => value?.trim().replace(/\s+/gu, ' ');
const name = (control, locale) => clean(control.names?.[locale] ?? control.name);
const locator = (control, locale) => [...[control.within ?? []].flat(), control].map(c => [c.role, name(c, locale)]);

// Detect separate, directly comparable single-option deltas. A checkbox
// inventory alone says nothing about which choices interact. Exclude paths
// with setup actions, other owners, different states or different readings.
function groupsOf(feature, rule) {
  const groups = new Map();
  const { page, id } = feature;
  if (!rule?.webFacts || !page?.journeys) return groups;
  const controls = new Map(page.controls?.map(c => [c.key, c]));
  for (const { locale, steps } of page.journeys) {
    const at = steps.findIndex(s => s.action === 'capture');
    if (at < 0 || steps.slice(0, at).some(s => s.action !== 'assert')) continue;
    const [before, toggle, after] = steps.slice(at);
    if (toggle?.action !== 'check' || after?.action !== 'assert' || !after.expect?.plus ||
        after.expect.plus !== before.as || !before.control || before.control !== after.control ||
        !after.label || clean(before.label) !== clean(after.label) || before.currency !== after.currency ||
        before.read !== 'amount' || after.read !== 'amount' || [before, toggle, after].some(s => s.feature !== id)) continue;
    const fact = rule.webFacts[after.expect.fact];
    const bill = controls.get(before.control), choice = controls.get(toggle.control);
    if (!(fact?.value > 0) || fact.currency !== after.currency || fact.source !== after.source ||
        !bill || !choice || !['checkbox','switch'].includes(choice.role) || bill.state !== choice.state) continue;
    const label = clean(after.label), currency = after.currency;
    const key = JSON.stringify([locale, bill.key, label, currency]);
    if (!groups.has(key)) groups.set(key, { bill, label, currency, locale, choices: new Map() });
    const choices = groups.get(key).choices;
    const prior = choices.get(choice.key);
    assert(!prior || prior.fact.value === fact.value, id + ' conflicting price changes for ' + choice.key);
    choices.set(choice.key, { choice, fact });
  }
  return groups;
}

function matchingOutput(feature, group, model) {
  const { table, cases } = model;
  const { web } = table;
  if (!web || web.after || web.locale !== group.locale) return;
  const output = Object.keys(table.outputs).find(key => {
    const reading = web.outputs[key];
    return reading?.control === group.bill.key && reading.read === 'amount' &&
      clean(reading.label) === group.label && table.outputs[key].currency === group.currency;
  });
  if (!output) return;
  const initial = Object.fromEntries(Object.entries(table.inputs).map(([k, v]) => [k, v.initial]));
  const lookup = state => cases.find(row => Object.keys(state).every(k => row.when[k] === state[k]));
  const base = lookup(initial);
  let linked = 0;
  for (const { choice, fact } of group.choices.values()) {
    const key = Object.keys(table.inputs).find(k => web.inputs[k] === choice.key);
    if (!key) continue;
    linked++;
    const selected = lookup({ ...initial, [key]: true });
    if (!base || !selected) continue; // The table checker asks for these rows.
    const x = base.then[output], y = selected.then[output];
    assert(!initial[key] && Number.isSafeInteger(x) && Number.isSafeInteger(y) && y - x === fact.value,
      feature + ' ' + name(choice, web.locale) + ' price change at ' + fact.source +
      ' contradicts decision table rows ' + base.sources[0] + ' and ' + selected.sources[0]);
  }
  if (linked === group.choices.size) return output;
}

export function priceCombinations(feature, rule) {
  const result = [];
  const groups = groupsOf(feature, rule);
  if (!groups.size) return result;
  const model = rule.decisionTable && analyzeTable(rule.decisionTable, feature.id);
  for (const group of groups.values()) {
    const output = model && matchingOutput(feature.id, group, model);
    if (group.choices.size < 2) continue;
    const { bill, label, currency, locale } = group;
    const names = [...group.choices.values()].map(({ choice }) => name(choice, locale)).sort();
    // Keep question identity stable if auto-generated control keys change.
    const scope = name(bill, locale);
    const inputs = [...group.choices.values()].map(({ choice }) => JSON.stringify(locator(choice, locale))).sort();
    const signature = JSON.stringify([locale, bill.state, locator(bill, locale), label, currency, inputs]);
    const key = 'web-combination-' + createHash('sha256').update(signature).digest('hex').slice(0, 16);
    const options = names.slice(0, 3).map(n => '「' + n + '」').join('、') + (names.length > 3 ? '等选项' : '');
    const question = '「' + scope + '」中的' + options + '可以同时选择吗？若可以，初始、同时选择和分别取消时的「' +
      label + '」与明细分别是什么？顺序会影响结果吗？';
    result.push({ key, question, output });
  }
  return result;
}
