import { z } from 'zod';
import { dependencyWaves } from '../dependency-waves.mjs';
import { factsSchema, featureDecisions, passiveKinds, slug } from '../scenario-schema.mjs';

const key = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/).refine(id => !Object.hasOwn(Object.prototype, id));
const text = z.string().trim().min(1);
const label = z.strictObject({ 'zh-CN': text, en: text });
const references = z.array(key).refine(ids => new Set(ids).size === ids.length, 'Duplicate dependency');
const kinds = Object.keys(featureDecisions).filter(kind => !passiveKinds.includes(kind));
const observer = z.string().regex(/^(?:success|bytes|metadata|(?:sha256|changed|delta):[a-z][a-zA-Z0-9]*)$/);
const scenario = z.tuple([slug, z.enum(['accept', 'deny', 'reject', 'exception']), factsSchema]);
const definition = z.strictObject({
  id: key,
  label,
  after: references.default([]),
  terms: z.array(text).default([]),
  kinds: z.array(z.enum(kinds)).default([]),
  decisions: z.record(key.refine(id => !id.startsWith('risk-')), z.strictObject({ question: text, label })),
  provider: text, exports: text, test: text, risk: text,
  combinations: z.array(z.strictObject({ id: key, with: references.min(1), risk: text })).default([]),
  profiles: z.array(z.literal('follow-approval')).default([]),
  scenarios: z.strictObject({
    shared: z.array(scenario).min(1), tob: z.array(scenario).default([]), toc: z.array(scenario).default([]),
  }),
  parts: z.strictObject({
    adapter: z.record(slug, observer).optional(),
    migration: text.optional(), policy: text.optional(), ui: text.optional(),
  }).default({}),
  kit: z.strictObject({
    since: z.number().int().min(12).default(12),
    peer: text.optional(),
    requiresMigration: z.boolean().default(false),
    assets: z.array(z.string().regex(/^[a-z][a-z0-9-]*\.(sql|json)$/)).default([]),
    mutation: z.tuple([text, text]).refine(([from, to]) => from !== to, 'Mutation must change the source'),
  }).optional(),
});

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function reserve(set, id, kind) {
  if (set.has(id)) throw new Error('Duplicate ' + kind + ': ' + id);
  set.add(id);
}

// Compose trusted definitions once at startup. A project can select IDs,
// never provide paths, mutations or executable hooks to the worker.
export function composeModules(definitions) {
  const entries = z.array(definition).min(1).parse(definitions);
  const ids = entries.map(mod => mod.id);
  dependencyWaves(entries.map(({ id, after }) => ({ id, requires: after })));
  const byId = Object.fromEntries(entries.map(mod => [mod.id, mod]));
  const decisionLabels = {};
  const questions = new Map();
  const risks = new Set(['feedback', 'shared-account']);
  const assets = new Set(['postgres.mjs', 'form.ui.mjs', 'http.adapter.mjs']);
  const profiles = {};
  const combinations = [];
  const challenges = {};
  for (const mod of entries) {
    const { id } = mod;
    if (mod.kit) reserve(assets, id + '.mjs', 'kit asset');
    if (mod.parts.ui) reserve(assets, id + '.ui.mjs', 'kit asset');
    if (mod.parts.migration && !mod.kit?.assets.includes(id + '.sql')) reserve(assets, id + '.sql', 'kit asset');
    if ((mod.parts.policy || mod.kit?.requiresMigration) && !mod.parts.migration) {
      throw new Error('Missing migration for ' + id);
    }
    reserve(risks, id, 'risk');
    challenges['risk-' + id] = mod.risk;
    for (const [name, { question, label }] of Object.entries(mod.decisions)) {
      const other = decisionLabels[name];
      if (other && (questions.get(name) !== question || other.en !== label.en || other['zh-CN'] !== label['zh-CN'])) {
        throw new Error('Conflicting decision: ' + name);
      }
      questions.set(name, question);
      decisionLabels[name] = label;
      mod.decisions[name] = question;
    }
    for (const profile of mod.profiles) {
      if (Object.hasOwn(profiles, profile)) throw new Error('Duplicate profile: ' + profile);
      profiles[profile] = id;
    }
    for (const asset of mod.kit?.assets ?? []) reserve(assets, asset, 'kit asset');
    for (const combo of mod.combinations) {
      reserve(risks, combo.id, 'risk');
      if (combo.with.some(dep => dep === id || !Object.hasOwn(byId, dep))) throw new Error('Invalid combination: ' + combo.id);
      const name = 'risk-' + combo.id;
      challenges[name] = combo.risk;
      combinations.push({ owner: id, requires: combo.with, name });
    }
    if (mod.parts.adapter) {
      const observers = mod.parts.adapter;
      const used = new Set();
      for (const [, outcome, facts] of Object.values(mod.scenarios).flat()) {
        if (outcome === 'exception') throw new Error('Unsupported HTTP outcome for ' + id);
        for (const [fact, value] of Object.entries(facts)) {
          const selector = observers[fact];
          const type = selector === 'bytes' || selector?.startsWith('delta:') ? 'number' : 'boolean';
          if (!selector || typeof value !== type) throw new Error('Invalid HTTP observer for ' + id + '.' + fact);
          used.add(fact);
        }
      }
      if (used.size !== Object.keys(observers).length) throw new Error('Unused HTTP observer for ' + id);
    }
    for (const market of ['tob', 'toc']) {
      const used = new Set(['foreign-business-account', 'other-personal-account', 'cross-context']);
      for (const [event] of [...mod.scenarios.shared, ...mod.scenarios[market]]) reserve(used, event, id + ' event');
    }
  }
  return freeze({ ids, byId, combinations, challenges, profiles, decisionLabels });
}
