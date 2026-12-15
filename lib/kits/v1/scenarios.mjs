// Each entry is an invariant of the selected capability, regardless of SDK.
// Executed against the application adapter, separately from the bundled kit tests.
import { catalog } from '../../modules/index.mjs';

export function moduleScenarios(module, market, productMarket) {
  const scenarios = catalog.byId[module].scenarios;
  const variants = [...scenarios.shared];
  if (market === 'tob' || market === 'toc') variants.push(...scenarios[market]);
  if (market === 'tob') variants.push(['foreign-business-account', 'deny', { 'authority-inherited': false }]);
  if (market === 'toc') variants.push(['other-personal-account', 'deny', { 'authority-inherited': false }]);
  if (productMarket === 'mixed') variants.push(['cross-context', 'deny', { 'authority-inherited': false }]);
  return variants.map(([event, outcome, facts]) => ({
    input: { module, market, event }, expect: { outcome, effects: {}, facts },
  }));
}

// Opt-in for applications that model approval generations, reciprocal follows,
// private reads, a single approval notice and immediate bidirectional blocks.
export function* approvalScenarios(row, effects) {
  const histories = {
    absent: [], pending: ['request'], replay: ['request','approve'],
    withdrawn: ['request','withdraw'], stale: ['request','withdraw','request'],
    current: ['request','withdraw','request'], 'blocked-by-author': ['request','block-author'],
    'blocked-by-requester': ['request','block-requester'],
  };
  for (const [history, actions] of Object.entries(histories)) {
    for (const persona of ['requester','author','third']) {
      const owner = persona === 'author';
      const changes = owner && (history === 'pending' || history === 'current');
      const readable = changes || history === 'replay';
      const outcome = !owner || history === 'absent' ? 'deny' : readable ? 'accept' : 'reject';
      const pending = !readable && ['pending','current','stale'].includes(history);
      for (const reverse of ['none','pending','approved']) {
        const given = ['reverse-' + reverse, ...actions];
        const generation = history === 'current' ? 2 : history === 'absent' ? 0 : 1;
        const scenario = { actor: row.actor, profile: 'follow-approval', event: 'approve', given, persona, generation,
          outcome, effects: changes ? effects : {}, facts: { pending: Number(pending), readable,
            notices: Number(readable), reverse: history.startsWith('blocked-') ? 'none' : reverse } };
        yield { ...scenario, layer: 'backend' };
        if (row.page && owner && generation) {
          const steps = [...given];
          steps.splice(generation === 1 ? 2 : steps.length, 0, 'open-queue');
          yield { ...scenario, given: steps, layer: row.platform === 'web' ? 'web-e2e' : 'native-e2e' };
        }
      }
    }
  }
}
