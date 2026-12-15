import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import library from './user-flows.json' with { type: 'json' };
import common from './module-flows.json' with { type: 'json' };
import { termMatcher } from './design-intent.mjs';
import { audienceMarkets, inferMarket } from './product-modules.mjs';
import { effectsSchema, factsSchema } from './assurance.mjs';
import { assert } from './stage-files.mjs';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const text = z.string().trim().min(1);
const reference = z.strictObject({ app: text, basis: text, url: z.url().optional(), file: text.optional() })
  .refine(s => Boolean(s.file) !== Boolean(s.url));
const baseFlow = z.strictObject({
  id: slug, sources: z.array(slug).min(1), title: text, when: text,
  steps: z.array(z.tuple([slug, slug, text])).min(3).max(25),
  outcome: z.enum(['accept','reject','deny','exception']), facts: factsSchema,
});
const flowSchema = baseFlow.extend({
  rule: slug.regex(/^(tob|toc)-/), profile: z.literal('follow-approval').optional(),
  generation: z.union([z.literal(1), z.literal(2)]).optional(),
}).refine(f => !!f.profile === !!f.generation);
const moduleFlow = baseFlow.extend({
  market: z.enum(['tob','toc']).optional(),
  module: slug, signals: z.array(text).min(1).optional(), exclude: z.array(text).min(1).optional(),
  effects: effectsSchema.optional(),
}).refine(f => f.outcome !== 'deny' || !Object.keys(f.effects ?? {}).length);
const collection = z.strictObject({ version: z.literal(1), sources: z.record(slug, reference),
  flows: z.array(flowSchema).min(1) });
const industry = collection.parse(library);
const shared = collection.extend({ modules: z.record(slug, z.array(text).min(1)), flows: z.array(moduleFlow).min(1) }).parse(common);
export const flowModules = Object.freeze(Object.keys(shared.modules));
assert(!Object.keys(shared.sources).some(key => Object.hasOwn(industry.sources, key)), 'Duplicate flow source');
const sources = { ...industry.sources, ...shared.sources };
const index = new Map();
const signatures = new Set();
for (const flow of [...industry.flows, ...shared.flows]) {
  assert(!flow.module || Object.hasOwn(shared.modules, flow.module), 'Unknown module ' + flow.module);
  assert(!index.has(flow.id) && flow.sources.every(key => Object.hasOwn(sources, key)), 'Unknown source or duplicate flow ' + flow.id);
  const [persona, event] = flow.steps.at(-1);
  const given = flow.steps.slice(0, -1).map(([, action]) => action);
  const profile = flow.profile ? { profile: flow.profile, persona, generation: flow.generation } : {};
  const input = { given, event, ...profile };
  const signature = JSON.stringify([flow.rule ?? flow.module, input]);
  assert(!signatures.has(signature), 'Duplicate user flow input ' + flow.id);
  signatures.add(signature);
  index.set(flow.id, { ...flow, market: flow.module ? flow.market ?? 'shared' : flow.rule.split('-')[0], input });
}

// Only explicitly selected templates become journeys. Profiles already have an
// independent generator, so the corresponding examples are selectors only.
export function flowJourney(id, actor, journeyId = id) {
  const flow = index.get(id);
  assert(flow && !flow.profile, 'Unknown journey or profile-only example ' + id);
  return { id: slug.parse(journeyId), actor: slug.parse(actor), ...structuredClone(flow.input),
    outcome: flow.outcome, effects: { ...flow.effects }, facts: { ...flow.facts } };
}

export function userFlows({ id, market, rule, actor, module, app } = {}) {
  const items = [...index.values()].filter(f => (!market || f.market === market ||
    (f.market === 'shared' && ['tob','toc'].includes(market))) && (!module || module === f.module) &&
    (!app || f.sources.some(key => sources[key].app.toLowerCase() === app.toLowerCase())) &&
    (!rule || f.rule === rule) && (!id || f.id === id));
  return items.map(flow => ({
    ...structuredClone(flow),
    sources: flow.sources.map(key => ({ id: key, ...sources[key] })),
    ...(actor && !flow.profile && { journey: flowJourney(flow.id, actor) }),
  }));
}

function compare(flow, actor, scenario) {
  if (actor !== scenario.actor || scenario.profile !== flow.profile ||
      (!flow.profile && !scenario.journey) ||
      !Object.entries(flow.input).every(([key,value]) => isDeepStrictEqual(scenario[key], value))) return;
  const expectedWrite = flow.profile && flow.outcome === 'accept';
  const effects = expectedWrite ? { [scenario.resource]: 'write' } : flow.effects ?? {};
  return scenario.outcome === flow.outcome && isDeepStrictEqual(scenario.effects ?? {}, effects) &&
    Object.entries(flow.facts).every(([key,value]) => scenario.facts?.[key] === value) ? 'matched' : 'different';
}

// Restrict comparisons to the active audience, linked feature and exact
// history. Labels consume no additional execution slots and never grant a pass.
export function flowLabels(industry, row, scenario, market) {
  if (!(scenario.journey || scenario.profile)) return [];
  const labels = [];
  for (const flow of index.values()) {
    const applicable = flow.module ? flow.market === 'shared' || flow.market === market :
      industry.some(item => item.id === flow.rule && item.market === flow.market &&
      item.feature === row.id && item.status === 'linked');
    if (applicable && compare(flow, row.actor, scenario) === 'matched') labels.push('flow:' + flow.id);
  }
  return labels;
}

export function flowMarkets(brief, run) {
  const plan = audienceMarkets(brief, run);
  return new Map(plan.audiences.map(({ id, market }) =>
    [id, market !== 'auto' ? market : plan.market === 'mixed' ? 'auto' : plan.market]));
}

// Store role guidance once per template. It never replaces a frozen expectation.
export function flowSteps(labels) {
  const steps = {};
  for (const label of labels) {
    if (!label.startsWith('flow:')) continue;
    const id = label.slice(5);
    const flow = index.get(id);
    if (flow?.module && !Object.hasOwn(steps, id)) steps[id] = structuredClone(flow.steps);
  }
  return steps;
}

function example(flow, status, fields) {
  const { id, title, market, rule, module, when, steps, facts, outcome, input, effects } = flow;
  return { id, title, market, ...(rule && { rule }), ...(module && { module, effects: effects ?? {} }),
    when, steps, facts, outcome, input, status, ...fields, sources: flow.sources.map(key => sources[key].app) };
}

// A modifier belongs to the module being described. For example, offline
// documents and a canvas with undo do not imply offline canvas editing.
function moduleSignals(prose, feature) {
  const full = termMatcher(prose);
  const active = flowModules.filter(id => shared.modules[id].some(term => full(term) > 0));
  const scopes = new Map();
  if (active.length > 1) {
    let current = [];
    const parts = new Map(active.map(id => [id, []]));
    for (const clause of prose.split(/(?<=[，,、。！？!?；;\n])/u)) {
      const match = termMatcher(clause);
      const mentioned = active.filter(id => shared.modules[id].some(term => match(term) > 0));
      if (mentioned.length) current = mentioned;
      for (const id of current) parts.get(id).push(clause);
    }
    for (const [id, clauses] of parts) scopes.set(id, termMatcher(clauses.join('')));
  } else if (active.length) scopes.set(active[0], full);
  if (feature?.kind === 'upload' && !scopes.has('file-upload')) scopes.set('file-upload', full);
  if (feature?.kind === 'search' && !scopes.has('search-filter')) scopes.set('search-filter', full);
  return flow => {
    const local = scopes.get(flow.module);
    const has = terms => terms.some(term => local(term) > 0 && full(term) > 0);
    return local && (!flow.signals || has(flow.signals)) && (!flow.exclude || !has(flow.exclude));
  };
}

// Module templates are suggestions, independent of mandatory industry bindings.
// Group repeated signals, but never let one audience supply another's evidence.
function moduleExamples(run, brief, rows) {
  const markets = brief && flowMarkets(brief, run);
  const byFeature = new Map(rows.map(row => [row.id, row]));
  // The draft helper can run before requirements are complete enough to compile.
  const authored = new Map((brief?.assurance?.rules ?? []).map(rule => [rule.feature, rule.journeys]));
  const matches = new Map();
  function collect(market, prose, feature, actor) {
    const suggests = moduleSignals(prose, feature);
    const row = byFeature.get(feature?.id);
    const journeys = row?.scenarios?.filter(s => s.journey) ??
      (authored.get(feature?.id) ?? []).map(j => ({ ...j, journey: j.id }));
    for (const flow of shared.flows) {
      if (flow.market && flow.market !== market && (brief || market !== 'auto')) continue;
      const template = index.get(flow.id);
      const statuses = journeys.map(s => compare(template, actor, s));
      const status = statuses.includes('different') ? 'different' : statuses.includes('matched') ? 'matched' : 'candidate';
      if (status === 'candidate' && !suggests(flow)) continue;
      const target = flow.market ?? market;
      const key = [target, actor, flow.id].join('/');
      const item = matches.get(key) ?? example(template, status, { market: target, ...(actor && { actor }), features: [] });
      if (feature) item.features.push({ id: feature.id, status });
      if (status === 'different' || item.status === 'matched') item.status = status;
      matches.set(key, item);
    }
  }
  if (brief) {
    for (const flow of brief.flows) {
      if (!run.platforms.includes(flow.platform) || (run.mode === 'incremental' && !brief.changedFlowIds.includes(flow.id))) continue;
      const market = markets.get(flow.audienceId) ?? 'auto';
      for (const f of flow.features ?? []) collect(market, [f.title, f.expected].join('\n'), f, flow.audienceId);
    }
  } else {
    const prose = [run.idea, ...(run.conversation ?? []).flatMap(c => c.answers.map(a => a.answer))].filter(Boolean).join('\n');
    const market = !run.market || run.market === 'auto' ? inferMarket(prose) : run.market;
    if (market === 'mixed') {
      for (const clause of prose.split(/[\n。！？!?，,；;]/u)) collect(inferMarket(clause), clause);
    } else collect(market, prose);
  }
  return [...matches.values()];
}

export const flowSelectionsSchema = z.array(z.strictObject({ feature: slug, id: slug })).min(1).max(512);

// Expand before approval. The accepted brief remains self-contained even if
// the catalog changes or the product is handed off to another worker.
export function prepareFlowBrief(brief, run, selections) {
  assert(run.protocolVersion >= 17 && brief?.version === 2 && Array.isArray(brief.assurance?.rules),
    '选择流程需要版本 2 的 brief 和 assurance.rules。');
  const parsed = flowSelectionsSchema.safeParse(selections);
  assert(parsed.success, 'flowSelections 需要 1 到 512 项 {feature,id}。');
  const preparedBrief = structuredClone(brief);
  const choices = new Map();
  for (const item of moduleExamples(run, preparedBrief, [])) {
    for (const { id } of item.features) choices.set(id + '/' + item.id, item.actor);
  }
  const rules = new Map(preparedBrief.assurance.rules.map(rule => [rule.feature, rule]));
  const selectedFlows = [];
  const seen = new Set();
  for (const { feature, id } of parsed.data) {
    const key = feature + '/' + id;
    if (seen.has(key)) continue;
    seen.add(key);
    const actor = choices.get(key), rule = rules.get(feature);
    assert(actor && rule, key + ' 不在当前功能、受众或变更范围的模块候选中。');
    assert(rule.access?.[actor] === 'allow', key + ' 主角色没有该功能权限。');
    const journey = flowJourney(id, actor);
    const existing = rule.journeys ??= [];
    const prior = existing.find(j => j.actor === actor && j.event === journey.event && isDeepStrictEqual(j.given, journey.given));
    if (prior) {
      assert(compare(index.get(id), actor, { ...prior, journey: prior.id }) === 'matched',
        key + ' 已有相同操作但结果、写入或事实不同，请核对产品约定。');
    } else {
      assert(!existing.some(j => j.id === id), key + ' 已有同名但操作不同的 journey。');
      assert(existing.length < 128, feature + ' 场景数量超过上限。');
      existing.push(journey);
    }
    selectedFlows.push({ feature, id, actor, journey: prior?.id ?? id, status: prior ? 'reused' : 'added' });
  }
  return { preparedBrief, selectedFlows };
}

export function flowExamples(industry = [], rows = [], run, brief) {
  const examples = [];
  for (const item of industry) {
    if (item.status === 'excluded') continue;
    const row = rows.find(r => r.id === item.feature);
    for (const flow of index.values()) {
      if (item.id !== flow.rule || item.market !== flow.market) continue;
      const statuses = row?.scenarios?.map(s => compare(flow, row.actor, s)) ?? [];
      const status = statuses.includes('different') ? 'different' : statuses.includes('matched') ? 'matched' : 'candidate';
      examples.push(example(flow, status, row && { feature: row.id }));
    }
  }
  if (run?.protocolVersion >= 17) examples.push(...moduleExamples(run, brief, rows));
  return structuredClone(examples);
}

export const flowGuide = 'Use flowExamples only when the stated policy applies. Module examples are optional, never add their IDs to assurance.industry. Each step is [role, action, intent]. The last action is the event, prior actions are ordered setup. Bind the actual audience as actor. Reuse a matching journey or profile, never duplicate it. Preserve real role boundaries, final write effects and the product’s own expected facts. Do not introduce features or vendor-specific assumptions from these examples. A profile selector identifies one generated history, never add it as another journey.';
