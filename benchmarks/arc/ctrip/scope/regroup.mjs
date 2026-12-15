// Evaluator-authored diagnostic only. Preserve every action, permission,
// decision, exception and source. Re-index references after splitting a flow.
import assert from 'node:assert/strict';

export function regroup(original) {
  const brief = structuredClone(original);
  const owner = brief.audiences.find(a => a.id === 'account-traveler');
  function split(flowId, id, ids, need, trigger, success) {
    const flow = brief.flows.find(f => f.id === flowId);
    const selected = flow.features.filter(f => ids.includes(f.id));
    assert.deepEqual(selected.map(f => f.id), ids);
    const other = flow.features.filter(f => !ids.includes(f.id));
    const next = { id, audienceId: owner.id, platform: flow.platform, trigger, success, features: selected };
    const ref = owner.needs.push(need);
    for (const feature of selected) feature.needs = [ref];
    for (const [index, field] of [['steps', 'steps'], ['edges', 'edgeCases']]) {
      const values = flow[field];
      function compact(features) {
        const keep = new Set(features.flatMap(f => f[index]));
        const keys = [...keep].sort((a, b) => a - b);
        const position = i => keys.indexOf(i) + 1;
        for (const f of features) {
          if (index === 'edges') {
            const rule = brief.assurance.rules.find(r => r.feature === f.id);
            for (const exception of rule.exceptions) exception.edge = position(exception.edge);
          }
          f[index] = f[index].map(position);
        }
        return keys.map(i => values[i - 1]);
      }
      next[field] = compact(selected);
      flow[field] = compact(other);
    }
    flow.features = other;
    brief.flows.push(next);
  }
  split('book-flight', 'reuse-passenger', ['select-frequent-passenger', 'remove-booking-passenger'],
    'Use saved details during checkout.', 'Open Frequent passengers while signed in.',
    'The checkout reflects the selection without changing the saved list.');
  split('account-access', 'end-session', ['log-out'], 'End my session.',
    'Open My account while signed in.', 'Private details are hidden and sign-in is available.');
  return brief;
}
