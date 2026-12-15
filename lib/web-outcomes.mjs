import { recordFields } from './web-records.mjs';
import { passive } from './web-assertions.mjs';

// Project source expectations only. Never project a captured browser value.
export function summarizeJourney({ id, owner, flowIds, steps, locale, inactive, table }) {
  const summary = { id, owner, flowIds, locale, controls: steps.map(step => step.target.id) };
  if (inactive) summary.inactive = true;
  if (table || steps.some(s => s.action === 'records' || s.action === 'reload')) summary.actions = steps.map(s => s.action);
  if (table) {
    summary.table = table;
    summary.toggles = steps.flatMap((s, i) => s.toggle ? [{ step: i + 1, key: s.toggle, checked: s.action === 'check' }] : []);
  }
  for (const [i, { target, action, read, source, expect, as, currency, label, transition }] of steps.entries()) {
    const operation = steps[i];
    if (action === 'records') (summary.collections ??= []).push({
      step: i + 1, source, match: operation.match, ...(operation.empty && { empty: operation.empty }),
      ...(operation.differBy && { differBy: [...operation.differBy] }),
      items: operation.items.map(item => ({ id: item.id, fields: recordFields(item).map(p => p.capture),
        ...(item.dateDescription && { dateDescription: item.dateDescription.capture }) })),
    });
    if (operation.record) (summary.recordActions ??= []).push({
      step: i + 1, action, record: operation.record, source, ...(operation.fresh && { fresh: operation.fresh.id }),
    });
    if (action === 'reload') (summary.reloads ??= []).push({ step: i + 1, source, repeat: operation.repeat ?? 1 });
    if (transition) (summary.transitions ??= []).push({ step: i + 1, feature: target.feature, ...transition });
    if (read) (summary.observations ??= []).push({
      step: i + 1, action, read, ...(source && { source, expect }), ...(as && { as }),
      ...(currency && { currency }), ...(label && { label }),
      ...(table && expect?.column && { expected: steps[i].expected }),
    });
    if (target.absent) (summary.absences ??= []).push({ step: i + 1, controls: target.absent.map(c => c.id) });
  }
  return summary;
}

// Classify planned comparisons per feature, separately from control coverage
// and runtime receipts. Merely reaching a named result cannot show it changed.
export function planWebOutcomes(pages, addressed, paths, run, brief) {
  const included = pages.filter(row => run.mode !== 'incremental' || brief.changedFlowIds.includes(row.flowId));
  const visited = new Set(), checks = new Map();
  for (const { id: journey, steps } of paths) {
    const visible = new Map(), absent = new Map();
    let actions = 0;
    for (const [i, { action, target, expect, transition }] of steps.entries()) {
      const { feature } = target;
      visited.add(feature);
      const record = kind => {
        if (!checks.has(feature)) checks.set(feature, []);
        checks.get(feature).push({ journey, step: i + 1, kind });
      };
      if (transition) record('transition');
      if (target.transfer) record('transfer');
      if (actions && action === 'records') record('records');
      if (action === 'openRecord' || action === 'removeRecord') record(action);
      if (steps[i].restoredFrom) record('reload');
      if (!passive(action)) {
        actions++;
        continue;
      }
      if (action === 'capture') continue;
      if (actions && action === 'assert') record(expect.column ? 'table' : expect.sameAs ? 'sameAs' : expect.plus ? 'delta' : 'fact');
      if (actions && action === 'value') record('literal');
      // Receipt of a positive observation alone is weak. An earlier opposite
      // observation, separated by an action, establishes an actual change.
      if ((absent.get(target.id) ?? Infinity) < actions) record('appeared');
      if (target.absent?.some(other => (visible.get(other.id) ?? Infinity) < actions)) record('disappeared');
      visible.set(target.id, actions);
      absent.delete(target.id);
      for (const other of target.absent ?? []) {
        absent.set(other.id, actions);
        visible.delete(other.id);
      }
    }
  }
  const summary = { features: included.length, unmapped: [], unvisited: [], noComparison: [], compared: [] };
  for (const { id } of included) {
    if (!addressed.has(id)) summary.unmapped.push(id);
    else if (!visited.has(id)) summary.unvisited.push(id);
    else if (!checks.has(id)) summary.noComparison.push(id);
    else summary.compared.push({ feature: id, checks: checks.get(id) });
  }
  return summary;
}
