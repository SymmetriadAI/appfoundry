import { isDeepStrictEqual } from 'node:util';
import { assert } from './stage-files.mjs';
import { entryCases } from './domain-scope.mjs';
import { summarizeJourney } from './web-outcomes.mjs';
import { inspectTables, tableKey } from './decision-tables.mjs';
import { passive, sameLocator, unitOf } from './web-assertions.mjs';

// Vertices are selections. Each directed edge flips one input. Prefer a
// fresh edge at the current vertex and avoid an immediate reversal. When
// necessary, reach an uncovered edge by a shortest sequence of single flips.
function walks(inputs, initial, budget) {
  const vertices = 2 ** inputs.length;
  const flags = inputs.map((_, i) => 1 << i);
  const todo = new Set(Array.from({ length: vertices }, (_, from) =>
    flags.map(bit => ({ from, bit }))).flat());
  const paths = [];
  while (todo.size) {
    let state = initial;
    const path = [];
    while (path.length < budget && todo.size) {
      // Re-enter a fresh session at home instead of splitting an otherwise
      // complete cycle just before the last edge.
      if (state === initial && path.length && path.length + todo.size > budget) break;
      let best;
      for (const edge of todo) {
        const prefix = flags.filter(bit => (state ^ edge.from) & bit);
        const cost = 2 * prefix.length + Number(path.at(-1) === edge.bit);
        if (!best || cost < best.cost) best = { cost, prefix, edge };
      }
      if (path.length + best.prefix.length + 1 > budget) break;
      for (const bit of [...best.prefix, best.edge.bit]) {
        for (const e of todo) if (e.from === state && e.bit === bit) todo.delete(e);
        path.push(bit);
        state ^= bit;
      }
    }
    assert(path.length && paths.length < 16, 'Split the table or shorten its setup to fit the journey budget');
    paths.push(path);
  }
  return paths;
}

function bindTable(model, entries, owner, paths) {
  const { feature, summary, table } = model;
  const { web } = table;
  const where = feature + ' decisionTable';
  assert(owner?.platform === 'web' && owner.page, where + ' binding requires a Web page');
  const prefix = web.after && paths.find(p => !p.table && !p.inactive && p.id === web.after);
  const targets = entries.filter(e => e.feature === feature && e.key);
  const resolve = (key, name) => {
    const target = targets.find(e => e.key === key);
    assert(target && !target.transfer && ![...[target.within ?? []].flat(), target].some(t =>
      /\$\{/.test(t.names?.[web.locale] ?? t.name ?? '')), name + ' needs a local control with a fixed name');
    return target;
  };
  const used = [];
  const columns = [];
  for (const side of ['inputs', 'outputs']) {
    assert(isDeepStrictEqual(Object.keys(web[side]).sort(), summary[side]), where + ' must bind all ' + side);
    for (const key of summary[side]) {
      const input = side === 'inputs';
      const binding = input ? { control: web.inputs[key], read: 'checked' } : web.outputs[key];
      const name = where + '.' + key;
      const target = resolve(binding.control, name);
      assert(!used.length || used[0].state === target.state, name + ' must stay in the same page state');
      if (input) assert(['switch','checkbox'].includes(target.role), name + ' requires a reversible toggle');
      const def = table[side][key];
      const read = { target, read: binding.read, ...(binding.label && { label: binding.label }),
        ...(def.currency && { currency: def.currency }) };
      const unit = unitOf(read, name);
      const type = input ? 'boolean' : def.currency ?? (def.type === 'text' ? 'string' : def.type);
      assert(unit === type && (!def.optional || binding.label), name + ' incompatible reading or missing line label');
      for (const column of columns) {
        if (!sameLocator(column.read.target, target, web.locale)) continue;
        const earlier = column.read.label?.replace(/\s+/gu, ' ');
        const current = read.label?.replace(/\s+/gu, ' ');
        assert(earlier && current && earlier !== current, name + ' must identify an independent observation');
      }
      used.push(target);
      columns.push({ key, input, read });
    }
  }
  if (web.after) {
    const last = prefix?.steps.at(-1);
    assert(prefix && prefix.actor === owner.actor && prefix.locale === web.locale && passive(last.action) &&
      last.target.pageId === owner.page.id && last.target.state === used[0].state, where + ' needs an active setup ending on this page and state');
  }
  const setup = prefix?.steps ?? [];
  const flowIds = [...new Set([...(prefix?.flowIds ?? []), owner.flowId])];
  const panels = new Map();
  for (const inspection of web.inspections ?? []) {
    const { id, outputs, changes } = inspection;
    const trigger = resolve(inspection.trigger, id), panel = resolve(inspection.panel, id);
    assert(trigger.role === 'button' && trigger.state === used[0].state &&
      ['dialog', 'region'].includes(panel.role) && panel.state !== trigger.state &&
      !columns.some(c => sameLocator(c.read.target, panel, web.locale)),
    id + ' needs a button opening a distinct panel in a new state');
    assert(!panels.has(id) && changes.every(k => summary.inputs.includes(k)) &&
      new Set(outputs).size === outputs.length, id + ' duplicate inspection, output or unknown input');
    const readings = outputs.map(key => {
      const item = columns.find(c => !c.input && c.key === key);
      assert(item?.read.read === 'amount' && item.read.label, id + ' needs a named amount ' + key);
      return { key, read: { ...item.read, target: panel } };
    });
    assert(new Set(readings.map(r => r.read.label.replace(/\s+/gu,' '))).size === readings.length,
      id + ' needs distinct line labels in the panel');
    assert(setup.length + columns.length + changes.length * (1 + columns.length) + 2 + readings.length <= 40,
      id + ' inspection exceeds the 40-step journey budget');
    used.push(trigger, panel);
    panels.set(id, { ...inspection, trigger, panel, readings });
  }
  return { columns, setup, flowIds, targets: used, panels };
}

function buildPaths(model, owner, bound) {
  const { feature, table, cases, summary } = model;
  const { inputs } = summary;
  const { columns, setup, flowIds } = bound;
  for (const k of summary.outputs) {
    assert(cases.some(row => row.then[k] !== null), feature + ' needs a positive witness for ' + k);
  }
  const mask = when => inputs.reduce((value, k, i) => value + (when[k] ? 1 << i : 0), 0);
  const initial = mask(Object.fromEntries(inputs.map(k => [k, table.inputs[k].initial])));
  const casesByMask = new Map(cases.map(c => [mask(c.when), c]));
  const budget = Math.floor((40 - setup.length - columns.length) / (1 + columns.length));
  const plans = walks(inputs, initial, budget).map(walk => ({ walk }));
  for (const inspection of bound.panels.values()) {
    plans.push({ walk: inspection.changes.map(k => 1 << inputs.indexOf(k)), inspection });
  }
  assert(plans.length <= 16, feature + ' split the decision table to stay within 16 journeys');
  return plans.map(({ walk, inspection }, n) => {
    const steps = [...setup];
    let state = initial;
    const observe = () => {
      const row = casesByMask.get(state);
      for (const { key, input, read } of columns) {
        steps.push({ action: 'assert', ...read, source: input ? table.source : row.sources[0],
          expect: { column: key }, expected: input ? row.when[key] : row.then[key] });
      }
    };
    observe();
    for (const bit of walk) {
      const column = columns[Math.log2(bit)];
      state ^= bit;
      steps.push({ action: state & bit ? 'check' : 'uncheck', target: column.read.target, toggle: column.key });
      observe();
    }
    if (inspection) {
      const { trigger, panel, source, readings } = inspection;
      steps.push({ action: 'observe', target: { ...trigger, absent: [panel] } }, { action: 'click', target: trigger });
      for (const { key, read } of readings) steps.push({ action: 'assert', ...read, source,
        expect: { column: key }, expected: casesByMask.get(state).then[key] });
    }
    const id = inspection?.id ?? 'table-' + (feature.length <= 60 ? feature : tableKey({ [feature]: true })) + '-' + (n + 1);
    return { id, owner: feature, actor: owner.actor, locale: table.web.locale, flowIds, table: feature, steps };
  });
}

// Translation validation. Reconstruct state from the actual operations. Use
// the source predicates directly, independently of mask generation and the
// precomputed cases. Check every column before and after every transition.
function verify(model, owner, bound, generated) {
  const { table, summary, feature } = model;
  const { columns, setup, flowIds } = bound;
  const edges = new Set();
  const panels = new Map(bound.panels);
  const panelLines = new Set(), visibleLines = new Set();
  const fail = feature + ' invalid decision table translation';
  assert(!summary.issues.length && generated.length > 0 && generated.length <= 16, fail);
  for (const path of generated) {
    assert(!path.inactive && path.owner === feature && path.actor === owner.actor && path.locale === table.web.locale &&
      isDeepStrictEqual(path.flowIds, flowIds) && path.steps.length <= 40 &&
      isDeepStrictEqual(path.steps.slice(0, setup.length), setup), fail + ' setup');
    const visit = panels.get(path.id);
    panels.delete(path.id);
    const history = [];
    const state = Object.fromEntries(summary.inputs.map(k => [k, table.inputs[k].initial]));
    let i = setup.length;
    for (;;) {
      const matching = table.rows.filter(r => Object.keys(r.when).every(k => r.when[k] === state[k]));
      assert(matching.length === 1, fail + ' ambiguous source');
      const [rule] = matching;
      for (const { key, input, read } of columns) {
        const actual = path.steps[i++];
        const expected = input ? state[key] : rule.then[key];
        const source = input ? table.source : rule.sources[0];
        assert(isDeepStrictEqual(actual, { action: 'assert', ...read, source, expect: { column: key }, expected }),
          fail + ' at step ' + i + ' (' + key + ')');
      }
      if (visit && history.length === visit.changes.length) {
        assert(isDeepStrictEqual(history, visit.changes), fail + ' panel history');
        const { trigger, panel } = visit;
        assert(isDeepStrictEqual(path.steps[i++], { action: 'observe', target: { ...trigger, absent: [panel] } }) &&
          isDeepStrictEqual(path.steps[i++], { action: 'click', target: trigger }), fail + ' open panel');
        for (const key of visit.outputs) {
          const expected = rule.then[key];
          const line = panel.key + '/' + key;
          panelLines.add(line);
          if (expected !== null) visibleLines.add(line);
          const label = table.web.outputs[key].label, currency = table.outputs[key].currency;
          assert(isDeepStrictEqual(path.steps[i++], { action: 'assert', target: panel, read: 'amount', label, currency,
            source: visit.source, expect: { column: key }, expected }), fail + ' panel amount ' + key);
        }
        assert(i === path.steps.length, fail + ' unexpected panel steps');
        break;
      }
      if (!visit && i === path.steps.length) break;
      const action = path.steps[i++];
      const key = action?.toggle;
      const field = columns.find(c => c.input && c.key === key);
      assert(field && isDeepStrictEqual(action, {
        action: state[key] ? 'uncheck' : 'check', target: field.read.target, toggle: key,
      }), fail + ' at step ' + i + ' (toggle)');
      history.push(key);
      if (!visit) edges.add(JSON.stringify([state, key]));
      state[key] = !state[key];
    }
    assert(i > setup.length + columns.length, fail + ' empty path');
  }
  assert(!panels.size, fail + ' missing inspection');
  assert(panelLines.size === visibleLines.size, fail + ' missing positive witness in the panel');
  const required = summary.inputs.length * summary.combinations;
  assert(edges.size === required, fail + ' covered ' + edges.size + '/' + required + ' directions');
  return { directions: required, journeys: generated.map(p => p.id),
    ...(bound.panels.size && { inspections: [...bound.panels.keys()] }) };
}

export function compileTableJourneys(models, rows, entries, paths) {
  const waiting = new Set(), generated = [];
  for (const model of models) {
    if (!model.table.web) continue;
    const owner = rows.find(r => r.id === model.feature);
    const bound = bindTable(model, entries, owner, paths);
    if (model.summary.issues.length) {
      // A pending rule cannot cover a control or generate a partial journey.
      for (const target of bound.targets) waiting.add(target.id);
      continue;
    }
    const compiled = buildPaths(model, owner, bound);
    model.summary.web = verify(model, owner, bound, compiled);
    generated.push(...compiled);
  }
  return { waiting, generated };
}

// Re-check the actual paths passed to the freezer. A missing group of
// generated journeys must also be detected, even if no trace remains.
export function verifyTableJourneys(brief, run, requirements) {
  const paths = requirements.webJourneys ?? [];
  const claimed = new Set(paths.filter(p => p.table));
  const reviews = requirements.webCoverage?.journeys.filter(p => p.table) ?? [];
  if (!claimed.size && !reviews.length && !requirements.decisionTables?.length &&
    !brief.assurance?.rules?.some(rule => rule.decisionTable)) return;
  const rows = brief.flows.flatMap(flow => (flow.features ?? []).map(f => ({
    id: f.id, page: f.page, platform: flow.platform, actor: flow.audienceId, flowId: flow.id,
  })));
  const entries = entryCases(rows);
  const models = inspectTables(brief, run, rows);
  for (const model of models) {
    if (!model.table.web) continue;
    const owner = rows.find(r => r.id === model.feature);
    const bound = bindTable(model, entries, owner, paths);
    const group = paths.filter(p => p.table === model.feature);
    for (const p of group) claimed.delete(p);
    model.summary.web = verify(model, owner, bound, group);
  }
  assert(!claimed.size, 'Unexpected decision table path');
  assert(isDeepStrictEqual(models.map(m => m.summary), requirements.decisionTables),
    'Changed decision table coverage');
  assert(isDeepStrictEqual(paths.filter(p => p.table).map(summarizeJourney), reviews),
    'Changed decision table browser review');
}
