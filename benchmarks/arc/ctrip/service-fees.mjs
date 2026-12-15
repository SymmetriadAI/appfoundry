// Human-reviewed mapping of the public JD5162 single-passenger examples.
// Unselected options have no fee line. Selection order does not affect
// pricing. Those two assumptions belong to this study, never to the compiler.
import assert from 'node:assert/strict';
import { minorUnits } from '../../../lib/web-observations.mjs';

const owner = 'req-3-7';
const inspectBoth = 'inspect-combined-fees', inspectRemoval = 'inspect-retained-fees';
export const feePaths = ['table-req-3-7-1', 'table-req-3-7-2', inspectBoth, inspectRemoval];

export function bindServiceFees(get, links) {
  const services = get('req-3-6').source;
  const { source, page, rule } = get(owner);
  const refs = {};
  function read(key, find, pattern, count) {
    const clause = find(pattern);
    const amounts = [...clause.text.matchAll(/¥[\d,.]*\d/g)].map(m => minorUnits(m[0], 'CNY'));
    assert(amounts.length === count && amounts.every(Number.isSafeInteger), 'Review currency amounts in ' + clause.id);
    const link = links.find(l => l.source === clause.id);
    if (!link.targets.includes(owner)) link.targets.push(owner);
    refs[key] = clause.id;
    return amounts;
  }
  const [base] = read('base', services, /^JD5162 starts at ¥[\d,.]+ in "Fee breakdown"\.$/, 1);
  const [insurance] = read('insurance', services, /^Selecting "Combo insurance" within "Trip protection" adds ¥[\d,.]+;$/, 1);
  const [baggage] = read('baggage', services, /^"Extra 10 kg" in "Baggage allowance" adds ¥[\d,.]+ and raises /, 1);
  read('selected', services, /^Every selected service remains checked and appears in the breakdown\.$/, 0);
  const [lineI, onlyI] = read('onlyInsurance', services,
    /^- Then The option is checked, Fee breakdown adds Combo insurance: ¥[\d,.]+ and Order total becomes ¥[\d,.]+\.$/, 2);
  const [lineB, onlyB] = read('onlyBaggage', services,
    /^- Then The option is checked, Checked baggage: 30 kg appears, Fee breakdown adds Extra 10 kg: ¥[\d,.]+ and total becomes ¥[\d,.]+\.$/, 2);
  read('open', source, /^Opening fee details displays "Fee details"\.$/, 0);
  read('combine', source, /^- When Check Combo insurance and Extra 10 kg, then click Fee details\.$/, 0);
  const [both] = read('both', source, /^"Combo insurance" and "Extra 10 kg" compose to a one-passenger total ¥[\d,.]+;$/, 1);
  const removed = read('removed', source,
    /^removing insurance removes its ¥[\d,.]+ line while retaining ¥[\d,.]+ baggage and total ¥[\d,.]+\.$/, 3);
  const combined = read('lines', source,
    /^- Then Order total becomes ¥[\d,.]+ and Fee details displays separate Combo insurance: ¥[\d,.]+ and Extra 10 kg: ¥[\d,.]+ lines\.$/, 3);
  // A changed precondition, trigger or second example needs interpretation
  // even if the four headline prices still happen to agree.
  const starting = read('starting', source, /^Combo insurance and Extra 10 kg have been checked and total is ¥[\d,.]+\.$/, 1);
  read('uncheck', source, /^- When Uncheck Combo insurance and click Fee details\.$/, 0);
  const remaining = read('remaining', source, /^- Then Total becomes ¥[\d,.]+;$/, 1);
  const details = read('details', source, /^Fee details retains Extra 10 kg: ¥[\d,.]+ and removes Combo insurance: ¥[\d,.]+\.$/, 2);
  assert.deepEqual([lineI, lineB, onlyI, onlyB], [insurance, baggage, base + insurance, base + baggage]);
  assert.deepEqual(removed, [insurance, baggage, onlyB]);
  // The combination has its own quoted price. Do not fill it by addition.
  assert.deepEqual(combined, [both, insurance, baggage]);
  assert.deepEqual([...starting, ...remaining, ...details], [both, onlyB, baggage, insurance]);

  const choice = (key, name, group) => ({ key, role: 'checkbox', name,
    within: { role: 'group', name: group }, state: 'default', critical: true });
  page.states.push('fee-details');
  page.controls = [...(page.controls ?? []), choice('insurance', 'Combo insurance', 'Trip protection'),
    choice('baggage', 'Extra 10 kg', 'Baggage allowance'),
    { key: 'fees', role: 'complementary', name: 'Fee breakdown', state: 'default', critical: true },
    { key: 'details', role: 'button', name: 'Fee details', state: 'default', critical: true,
      within: { role: 'complementary', name: 'Fee breakdown' } },
    { key: 'panel', role: 'dialog', name: 'Fee details', state: 'fee-details', critical: true }];
  const output = label => ({ control: 'fees', read: 'amount', label });
  const amount = { type: 'amount', currency: 'CNY' };
  const row = (i, b, total, sources, amountOrder) => ({ sources, amountOrder, when: { insurance: i, baggage: b },
    then: { total, coverage: i ? insurance : null, allowance: b ? baggage : null } });
  const inspect = (id, source, changes) => ({ id, source, changes, trigger: 'details', panel: 'panel',
    outputs: ['coverage', 'allowance'] });
  rule.decisionTable = {
    source: refs.selected,
    inputs: { insurance: { label: 'Combo insurance', initial: false }, baggage: { label: 'Extra 10 kg', initial: false } },
    outputs: { total: { ...amount, label: 'Order total' },
      coverage: { ...amount, optional: true, label: 'Combo insurance' },
      allowance: { ...amount, optional: true, label: 'Extra 10 kg' } },
    rows: [
      row(false, false, base, [refs.base], ['total']),
      row(true, false, onlyI, [refs.onlyInsurance, refs.insurance], ['coverage', 'total']),
      row(false, true, onlyB, [refs.onlyBaggage, refs.baggage, refs.removed], ['allowance', 'total']),
      row(true, true, both, [refs.lines, refs.both, refs.insurance, refs.baggage], ['total', 'coverage', 'allowance']),
    ],
    web: { locale: 'en', after: 'book-economy', inputs: { insurance: 'insurance', baggage: 'baggage' },
      inspections: [
        inspect(inspectBoth, refs.lines, ['insurance', 'baggage']),
        inspect(inspectRemoval, refs.details, ['insurance', 'baggage', 'insurance']),
      ],
      outputs: { total: output('Order total'), coverage: output('Combo insurance'), allowance: output('Extra 10 kg') } },
  };
  return refs;
}
