import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { slug } from './scenario-schema.mjs';
import { minorUnits } from './web-observations.mjs';
import { assert } from './stage-files.mjs';

// A finite, single-hit relation over independent Boolean inputs. The row
// order is immaterial. Omitted conditions match either value, never a default.
const label = z.string().trim().min(1).max(64).optional();
const input = z.strictObject({ initial: z.boolean(), label });
const output = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('boolean'), label }),
  z.strictObject({ type: z.literal('text'), label }),
  z.strictObject({ type: z.literal('amount'), currency: z.enum(['CNY', 'USD', 'EUR']), optional: z.literal(true).optional(), label }),
]);
const columns = (cell, max) => z.record(slug, cell)
  .refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= max, 'Invalid decision table dimensions');
const cell = z.union([z.boolean(), z.int(), slug, z.null()]);
const observation = z.strictObject({
  control: slug, read: z.enum(['amount', 'checked', 'editable', 'value', 'text']),
  label: z.string().trim().min(1).max(160).optional(),
});
const inspection = z.strictObject({
  id: slug, source: slug, changes: z.array(slug).min(1).max(12),
  trigger: slug, panel: slug, outputs: z.array(slug).min(1).max(6),
});
const binding = z.strictObject({
  locale: z.enum(['en', 'zh-CN']), after: slug.optional(),
  inputs: z.record(slug, slug), outputs: z.record(slug, observation),
  inspections: z.array(inspection).min(1).max(8).optional(),
});
export const decisionTableSchema = z.strictObject({
  source: slug, inputs: columns(input, 3), outputs: columns(output, 6),
  web: binding.optional(),
  rows: z.array(z.strictObject({
    sources: z.array(slug).min(1).max(16), amountOrder: z.array(slug).min(1).max(6).optional(),
    when: z.record(slug, z.boolean()), then: z.record(slug, cell),
  })).max(16),
});

function missingFields(spec, rule, index, where) {
  const context = where + ' row ' + (index + 1);
  assert(new Set(rule.sources).size === rule.sources.length, context + ' duplicate source');
  for (const k of Object.keys(rule.when)) assert(Object.hasOwn(spec.inputs, k), context + ' unknown condition ' + k);
  for (const k of Object.keys(rule.then)) assert(Object.hasOwn(spec.outputs, k), context + ' unknown output ' + k);
  const missing = [];
  for (const [key, out] of Object.entries(spec.outputs)) {
    if (!Object.hasOwn(rule.then, key)) {
      missing.push(key);
      continue;
    }
    const value = rule.then[key];
    const valid = out.type === 'amount' ? Number.isSafeInteger(value) || (out.optional && value === null)
      : typeof value === (out.type === 'text' ? 'string' : 'boolean');
    assert(valid, context + ' invalid ' + out.type + ' ' + key);
  }
  if (rule.amountOrder) {
    const keys = new Set(rule.amountOrder);
    assert(keys.size === rule.amountOrder.length &&
      rule.amountOrder.every(k => spec.outputs[k]?.type === 'amount' && rule.then[k] !== null) &&
      Object.keys(rule.then).every(k => typeof rule.then[k] !== 'number' || keys.has(k)),
    context + ' amountOrder must name each present monetary output exactly once');
  }
  return missing;
}

// The order is a declaration made by the author. Only a direct quotation
// binds a price here. Never guess an order, parse bare numbers as prices,
// or calculate a total from explanatory prose. Keep source text out of errors.
export function verifyTableAmounts({ feature, table }, ledger) {
  for (const [i, row] of table.rows.entries()) {
    if (!row.amountOrder) continue;
    const [source] = row.sources;
    const where = feature + ' row ' + (i + 1) + ' at ' + source;
    const text = ledger.get(source)?.text;
    assert(text, where + ' needs a source clause');
    const tokens = [...text.matchAll(/-?(?:CNY|USD|EUR|[¥￥$€])\s*(?:\d+(?:[.,]\d+)*)?/gu)];
    assert(tokens.length === row.amountOrder.length, where + ' amountOrder differs from the number of prices');
    for (const [n, key] of row.amountOrder.entries()) {
      const { index, 0: token } = tokens[n];
      const left = text.slice(0, index), right = text.slice(index + token.length);
      const currency = table.outputs[key].currency;
      const value = minorUnits(token, currency);
      assert(!/[\p{Script=Latin}\p{N}_]$|[-+−]\s*$/u.test(left) &&
        !/^(?:[\p{Script=Latin}\p{N}_+%％十百千万亿]|[\s.,]+\d|[-–—/]\s*\d)/u.test(right) &&
        value !== undefined && value === row.then[key],
      where + ' ' + key + ' must match quoted ' + currency + ' amount ' + (n + 1));
    }
  }
}

export function tableKey(when) {
  const fields = Object.keys(when).sort().map(k => [k, when[k]]);
  return 'table-' + createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16);
}

export function matchesRow(rule, when) {
  return Object.entries(rule.when).every(([k, v]) => when[k] === v);
}

export function analyzeTable(raw, feature) {
  const where = feature + ' decisionTable';
  const parsed = decisionTableSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(where + '.' + issue.path.join('.') + ' ' + issue.message);
  }
  const table = parsed.data;
  const inputs = Object.keys(table.inputs).sort(), outputs = Object.keys(table.outputs).sort();
  assert(!inputs.some(k => outputs.includes(k)), where + ' input and output names must be distinct');
  const missing = table.rows.map((r, i) => missingFields(table, r, i, where));
  const issues = [], cases = [];
  for (let mask = 0; mask < 2 ** inputs.length; mask++) {
    const when = Object.fromEntries(inputs.map((k, i) => [k, Boolean(mask & (1 << i))]));
    const hits = table.rows.flatMap((row, i) => matchesRow(row, when) ? [i] : []);
    const numbers = hits.map(i => i + 1);
    if (!hits.length) {
      issues.push({ when, kind: 'gap', rows: numbers, fields: outputs });
      continue;
    }
    const first = hits[0];
    if (hits.length > 1) {
      const fields = outputs.filter(k => hits.some(i => table.rows[i].then[k] !== table.rows[first].then[k]));
      issues.push({ when, kind: fields.length ? 'conflict' : 'overlap', rows: numbers, fields });
    } else if (missing[first].length) {
      issues.push({ when, kind: 'incomplete', rows: numbers, fields: missing[first] });
    } else {
      const { sources, then, amountOrder } = table.rows[first];
      cases.push({ when, then, sources, ...(amountOrder && { amountOrder }) });
    }
  }
  // Show the same normalized assignments during discovery and after approval.
  // This projection contains only declared values, never live browser data.
  const summary = { feature, inputs, outputs, combinations: 2 ** inputs.length, unique: cases.length, issues,
    columns: { ...table.inputs, ...table.outputs }, cases };
  return { feature, table, summary, cases };
}

function describe(table, issue) {
  const values = Object.entries(issue.when).map(([k, v]) =>
    '「' + (table.inputs[k].label ?? k) + '」' + (v ? '选中' : '未选中')).join('、');
  const fields = issue.fields.map(k => '「' + (table.outputs[k].label ?? k) + '」').join('、');
  const refs = '第 ' + issue.rows.join('、') + ' 行';
  if (issue.kind === 'overlap') return values + '时，' + refs + '重复适用，请合并或限定适用条件。';
  if (issue.kind === 'conflict') return values + '时，' + refs + '对' + fields + '的规定不一致。应采用什么结果？';
  return values + '时，' + (issue.kind === 'gap' ? '还没有规则' : refs + '缺少结果') + '。' + fields +
    (issue.fields.length === 1 ? '应是什么？' : '应分别是什么？');
}

export function inspectTables(brief, run, rows, questions, decisionId) {
  if (!Array.isArray(brief?.assurance?.rules)) return [];
  const models = [], seen = new Set();
  for (const rule of brief.assurance.rules) {
    if (rule?.decisionTable === undefined) continue;
    assert(run.protocolVersion >= 30, 'decisionTable requires protocol v30');
    const row = rows.find(r => r.id === rule.feature);
    assert(row && !seen.has(row.id) && (run.mode !== 'incremental' || brief.changedFlowIds.includes(row.flowId)),
      'Unknown, unchanged or duplicate decision table feature ' + rule.feature);
    seen.add(row.id);
    const model = analyzeTable(rule.decisionTable, row.id);
    const { table, summary } = model;
    assert(!table.web || (row.platform === 'web' && row.page), row.id + ' decisionTable binding requires a Web page');
    assert(Array.isArray(brief.assurance.links), row.id + ' decisionTable requires source links');
    const refs = new Set([table.source, ...table.rows.flatMap(item => item.sources),
      ...(table.web?.inspections ?? []).map(item => item.source)]);
    for (const ref of refs) {
      const links = brief.assurance.links.filter(l => l.source === ref);
      assert(links.length === 1 && links[0].targets?.some(k => k === row.id || k.startsWith(row.id + '.')),
        row.id + ' decisionTable source must be linked to this feature: ' + ref);
    }
    if (questions) for (const issue of summary.issues) {
      const key = tableKey(issue.when);
      const id = decisionId(row.id, key);
      const value = describe(table, issue);
      if (!row.decisions[key]) row.required++;
      else if (row.decisions[key].source !== 'open') row.resolved--;
      row.decisions[key] = { source: 'open', value };
      const prompt = { id, featureId: row.id, key, text: ('「' + row.title + '」' + value).slice(0, 1200) };
      const previous = questions.find(q => q.id === id);
      if (previous) Object.assign(previous, prompt);
      else questions.push(prompt);
    }
    models.push(model);
  }
  return models;
}

// A follow-up must settle the actual input combination. Removing the table
// or simply marking the text of the question as confirmed is insufficient.
export function requireTableAnswer(before, after, { featureId, key }) {
  const get = spec => spec.assurance?.rules?.find(r => r.feature === featureId)?.decisionTable;
  const previous = get(before);
  if (!previous || !analyzeTable(previous, featureId).summary.issues.some(i => tableKey(i.when) === key)) return;
  const updated = get(after);
  assert(updated && isDeepStrictEqual(previous.inputs, updated.inputs) && isDeepStrictEqual(previous.outputs, updated.outputs),
    'Preserve the decision table dimensions for ' + featureId);
  assert(analyzeTable(updated, featureId).cases.some(c => tableKey(c.when) === key),
    'Resolve the decision table combination for ' + featureId + '.' + key);
}

export const tableGuide = `When an outcome depends only on 1–3 independent on/off options, model all combinations before implementation. Use rule.decisionTable={source,inputs,outputs,rows} with a linked source ID, inputs keyed by slug with {initial:boolean,label}, outputs keyed by other slugs with {type:"boolean"|"text"|"amount",label} (text values are slugs, amount adds currency CNY/USD/EUR and uses integer minor units). Each row is {sources:[linked IDs],when:{input:boolean},then:{output:value}}. When the first row source quotes all of its monetary outcomes, set row.amountOrder to the non-null amount keys in literal order. Use explicit currencies. The checker compares each quoted price before approval. An omitted condition matches either value. Exactly one complete row per assignment. Omit unknown output cells and leave combinations undecided to trigger questions. Never invent bundle prices or assume independent choices when order or history matters. Keep workflows and history in the state machine.
Resolve table-* questions by updating the actual row and linking the answer ID to both that row and feature.decision, with the decision on the feature. Preserve confirmed dimensions. For bound Web tables the worker links each such decision to the generated assertions automatically. Keep other rule.checks.`;

export const tableWebGuide = `For a reversible Web table add decisionTable.web={locale,inputs:{input:controlKey},outputs:{output:{control:controlKey,read:"amount"|"checked"|"editable"|"value"|"text",label?}}}. Use one page state with fixed local controls. Optional after names an active setup journey ending there. A named amount with optional:true accepts null for an absent line. To recheck named amounts in a newly opened region or dialog, add web.inspections entries with an id, source, changes (ordered input keys to flip), trigger (local button key), panel (local result key in a different state), and outputs (amount keys).
Alternatively, to derive fees put an explicit Fee table "Fees" marker above a pipe table in PRODUCT.md. Use headers like | [ ] Wrap | CNY Total | optional CNY Wrap | and a Markdown separator. Cells are yes/no/* and decimal major units, - for an absent optional line, blank for unknown output. [x] is initially checked. Chinese uses 费用决策表「费用明细」, 可选, 是/否/任意. Link every line to one feature, inspect --web-mapping, disambiguate web-fee-scope through scoped controls and regenerate stale tables from edited Markdown. When separate price changes share a total, settle web-combination-* questions with a bound table or an explicit history for exclusions and order-dependent behavior. Do not copy the example prices or names into unrelated projects.`;

export const tableBuildGuide = 'Read each decisionTable on brief.assurance.rules. Implement the declared initial state, every unique result and reversible change, preserving other choices. Use exact minor units for amounts and remove an absent fee line. Keep named controls in their declared scopes. Generated Web journeys run independently. Keep production logic independent of the test paths.';
