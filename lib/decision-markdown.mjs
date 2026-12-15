import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assert } from './stage-files.mjs';
import { analyzeTable, tableKey } from './decision-tables.mjs';
import { minorUnits } from './web-observations.mjs';

// A deliberately small, opt-in subset of Markdown. Never interpret a
// generic price list, examples or an unlinked fragment as a complete model.
const title = /^(?:Fee table "([^"]+)"|费用决策表「([^」]+)」)$/u;
const id = (kind, label) => kind + '-' + createHash('sha256').update(label).digest('hex').slice(0, 14);
const clean = text => text.trim().replace(/\s+/gu, ' ');

function name(text, where) {
  const label = clean(text);
  assert(label && label.length <= 64 &&
    !/password|passcode|secret|密码|口令|密钥|^(unknown|tbd|待定|未确定)$|[@<>{}|\\]|\d{7,}/i.test(label),
  where + ' needs a fixed, public label');
  return label;
}

function cells(line, width) {
  const row = line?.text ?? '';
  const values = row.slice(1, -1).split('|').map(clean);
  assert(row.startsWith('|') && row.endsWith('|') && (!width || width === values.length),
    (line?.id ?? 'Fee table') + ' needs a pipe-delimited row of matching width');
  return values;
}

function parse(header, body, match) {
  const scope = name(match[1] ?? match[2], header.id);
  const locale = match[1] ? 'en' : 'zh-CN';
  const labels = cells(body[0]);
  const table = { source: body[0].id, inputs: {}, outputs: {}, rows: [] };
  const columns = labels.map(value => {
    const toggle = /^\[([ xX])\] (.+)$/.exec(value);
    const money = /^(?:(optional|可选) )?(CNY|USD|EUR) (.+)$/.exec(value);
    assert(toggle || money, body[0].id + ' expected a checkbox or currency column');
    const label = name(toggle ? toggle[2] : money[3], body[0].id);
    const key = id(toggle ? 'choice' : 'amount', label);
    const side = toggle ? table.inputs : table.outputs;
    assert(!side[key] && (!toggle || label !== scope), body[0].id + ' duplicate label ' + label);
    side[key] = toggle ? { label, initial: toggle[1] !== ' ' }
      : { label, type: 'amount', currency: money[2], ...(money[1] && { optional: true }) };
    return key;
  });
  assert(cells(body[1], columns.length).every(s => /^:?-{3,}:?$/.test(s)), header.id + ' missing table separator');
  for (const line of body.slice(2)) {
    const when = {}, then = {};
    cells(line, columns.length).forEach((value, i) => {
      const key = columns[i];
      const out = table.outputs[key];
      if (!out) {
        if (['*','任意'].includes(value)) return;
        assert(/^(yes|no|是|否)$/i.test(value), line.id + ' expected yes, no or *');
        when[key] = /^(yes|是)$/i.test(value);
      } else if (value === '-' && out.optional) then[key] = null;
      else if (value) {
        const amount = minorUnits(value.replace(/^(-?)/, '$1' + out.currency + ' '), out.currency);
        assert(amount !== undefined, line.id + ' invalid ' + out.currency + ' amount for ' + out.label);
        then[key] = amount;
      }
    });
    table.rows.push({ sources: [line.id], when, then });
  }
  return { scope, locale, table, heading: header.id };
}

export function feeTables(brief, run, sources) {
  const blocks = new Map();
  if (!(run.protocolVersion >= 30 && run.platforms.includes('web'))) return blocks;
  const lines = sources.filter(s => s.kind === 'prd');
  const targets = new Map(brief.assurance?.links?.map(link => [link.source, link.targets ?? []]));
  const owner = line => {
    const features = new Set(targets.get(line.id)?.map(t => t.split('.')[0]));
    assert(features.size === 1, line.id + ' needs one fee table owner');
    return [...features][0];
  };
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i];
    const match = title.exec(header.text);
    if (!match) {
      assert(!/^(?:Fee table ["“]|费用决策表[「“"])/u.test(header.text), header.id + ' malformed fee table title');
      continue;
    }
    const feature = owner(header);
    const flow = brief.flows.find(f => f.features?.some(item => item.id === feature && item.page));
    const rule = brief.assurance?.rules?.find(r => r.feature === feature);
    assert(flow?.platform === 'web' && rule && !blocks.has(feature) &&
      (run.mode !== 'incremental' || brief.changedFlowIds.includes(flow.id)),
    header.id + ' needs one changed Web feature and assurance rule per fee table');
    const body = [];
    while (lines[i + 1]?.text.startsWith('|')) {
      const line = lines[++i];
      assert(owner(line) === feature, line.id + ' changed fee table owner');
      body.push(line);
    }
    const block = parse(header, body, match);
    const { cases } = analyzeTable(block.table, feature);
    // Only an explicit answer link to this precise combination may supply
    // additional provenance. Prices continue to come from the Markdown.
    for (const row of cases) {
      const target = feature + '.' + tableKey(row.when);
      const answers = sources.filter(s => s.kind === 'answer' && targets.get(s.id)?.includes(target));
      if (answers.length) {
        const original = block.table.rows.find(r => r.sources[0] === row.sources[0]);
        original.sources.push(...answers.map(a => a.id));
      }
    }
    blocks.set(feature, block);
  }
  return blocks;
}

function bindings(page, { scope, locale, table }, previous) {
  const additions = [];
  const controls = [page.entry, ...(page.controls ?? [])].filter(Boolean);
  const web = { locale, ...(previous?.after && { after: previous.after }), inputs: {}, outputs: {},
    ...(previous?.inspections && { inspections: previous.inspections }) };
  let state;
  const resolve = (label, roles, selected) => {
    const matches = controls.filter(c => clean(c.names?.[locale] ?? c.name ?? '') === label);
    if (!matches.length && page.states.length === 1 && !selected) {
      const control = { key: id('fee', label), name: label, role: roles[0], state: page.states[0], critical: true };
      additions.push(control);
      matches.push(control);
    }
    const found = selected ? matches.find(c => c.key === selected) : matches[0];
    if (!found?.key || !roles.includes(found.role) ||
        (matches.length > 1 && !(selected && found.within)) || (state && state !== found.state)) return;
    state = found.state;
    return found.key;
  };
  const bill = resolve(scope, ['region', 'complementary', 'group'], Object.values(previous?.outputs ?? {})[0]?.control);
  if (!bill) return;
  for (const [key, input] of Object.entries(table.inputs)) {
    const control = resolve(input.label, ['checkbox', 'switch'], previous?.inputs?.[key]);
    if (!control) return;
    web.inputs[key] = control;
  }
  for (const [key, { label }] of Object.entries(table.outputs)) web.outputs[key] = { control: bill, label, read: 'amount' };
  return { additions, web };
}

export function deriveFees(feature, rule, block, { derived, ask, ambiguous }) {
  const previous = rule.decisionTable;
  if (previous) {
    const definition = { ...previous };
    delete definition.web;
    assert(isDeepStrictEqual(definition, block.table),
      feature.id + ' decisionTable differs from PRODUCT.md. Reconcile the rules or remove the old table and derive it again.');
  }
  const plan = !ambiguous && bindings(feature.page, block, previous?.web);
  if (!plan) {
    rule.decisionTable ??= block.table;
    return ask('web-fee-scope');
  }
  assert(!previous?.web || isDeepStrictEqual(previous.web, plan.web), feature.id + ' conflicting fee bindings');
  for (const control of plan.additions) {
    (feature.page.controls ??= []).push(control);
    const source = control.key === Object.values(plan.web.outputs)[0].control ? block.heading : block.table.source;
    derived.push({ feature: feature.id, source, control });
  }
  rule.decisionTable = { ...block.table, web: plan.web };
}

// Re-read the signed source when accepting a prepared draft, including
// callers that bypass derivation. Never repair a divergent draft in place.
export function verifyFees(brief, run, sources) {
  for (const [feature, block] of feeTables(brief, run, sources)) {
    const page = brief.flows.flatMap(f => f.features ?? []).find(f => f.id === feature).page;
    const actual = brief.assurance.rules.find(r => r.feature === feature).decisionTable;
    const plan = bindings(page, block, actual?.web);
    assert(plan && !plan.additions.length && isDeepStrictEqual(actual, { ...block.table, web: plan.web }),
      feature + ' derive and review the fee table and bindings from PRODUCT.md');
  }
}
