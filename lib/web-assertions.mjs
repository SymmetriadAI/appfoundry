import { z } from 'zod';
import { slug } from './scenario-schema.mjs';
import { assert } from './stage-files.mjs';

export const assertionGuide = 'For measurable Web outcomes, extend page.journeys with worker-owned {action:"assert",feature,control?,read,source,expect}. Link source to this feature in assurance.links. For initial conditions, prices or changes that only the browser must measure, declare rule.webFacts:{key:{source,value,currency?}} and use expect:{fact:key} with that same source and currency. Keep these distinct from application success facts. Use expect:{fact,history?} for a rule fact or a named rule journey, or {fact,edge} for an exception. Read editable or checked for booleans, text or value for nonempty slugs and amount with currency:"CNY"|"USD"|"EUR" for integer minor units. For amount, label can identify a unique visible total row within the named control. Additional output-only companion roles are status, cell, rowheader, complementary and group. To check calendar dates across navigation use read:"date" for a capture and a sameAs assertion. Show a single visible time element with an ISO datetime and the same complete date in the journey locale. Capture nonsensitive data with {action:"capture",feature,control?,read,as} plus currency and optional label for amounts. After an action compare via expect:{sameAs:captureKey} or {fact:deltaFact,plus:captureKey} for a same-currency change. An assert can also finish a path. Verify prerequisites before the first edit and values after navigation. Review webOutcomes for pages without comparisons. Decide which user-visible outcomes to verify even when a control is already on a journey. Never infer a price, edit mode or result from implementation. Ask about unresolved behavior.';

export const outputRoles = ['status', 'cell', 'rowheader', 'complementary', 'group'];

const reading = {
  read: z.enum(['text', 'value', 'checked', 'editable', 'amount', 'date', 'itemCount']),
  currency: z.enum(['CNY', 'USD', 'EUR']).optional(),
  label: z.string().trim().min(1).max(160).optional(),
};
const expected = z.union([
  z.strictObject({ fact: slug, history: slug.optional(), edge: z.int().positive().optional(), plus: slug.optional() }),
  z.strictObject({ sameAs: slug }),
]);

export function assertionSteps(reference) {
  return [
    z.strictObject({ ...reference, action: z.literal('capture'), ...reading, as: slug }),
    z.strictObject({ ...reference, action: z.literal('assert'), ...reading, source: slug, expect: expected }),
  ];
}

const fields = ['textbox', 'combobox', 'searchbox', 'spinbutton'];
const choices = ['radio', 'checkbox', 'switch'];
export const passive = action => ['observe', 'value', 'capture', 'assert', 'records'].includes(action);

export function unitOf({ read, currency, label, target, expect }, where) {
  const { role } = target;
  if (read === 'amount') {
    assert(currency && ![...fields, ...choices].includes(role), where + ' amount needs currency and visible output');
    return currency;
  }
  assert(!currency && !label, where + ' currency and label are only valid for amount');
  if (read === 'itemCount') {
    assert(['region', 'group', 'dialog', 'complementary'].includes(role), where + ' itemCount needs a named collection');
    return 'number';
  }
  if (read === 'date') {
    assert(![...fields, ...choices].includes(role) && (!expect || expect.sameAs),
      where + ' date needs a visible calendar output and a sameAs comparison');
    return 'date';
  }
  if (read === 'checked') assert(choices.includes(role), where + ' checked needs a choice');
  if (read === 'editable' || read === 'value') assert(fields.includes(role), where + ' requires a field');
  if (read === 'text') assert(!fields.includes(role), where + ' read field values with value');
  return ['checked', 'editable'].includes(read) ? 'boolean' : 'string';
}

// Resolve once before implementation. Never ask the application adapter to
// supply the expected value or to decide whether an observation passed.
function resolveFact({ expect, target, read, currency, source }, rule, unit, where) {
  const { history, edge, fact, plus } = expect;
  assert(!(history && edge), where + ' choose either a history or an exception');
  let record = rule;
  if (history) {
    record = rule.journeys?.find(j => j.id === history);
    assert(record && record.actor === target.actor, where + ' unknown history for this actor');
  }
  if (edge) record = rule.exceptions?.find(e => e.edge === edge);
  if (!history && !edge && rule.webFacts && Object.hasOwn(rule.webFacts, fact)) {
    const bound = rule.webFacts[fact];
    assert(!rule.facts || !Object.hasOwn(rule.facts, fact), where + ' ambiguous fact ' + fact);
    assert(bound.source === source && bound.currency === currency, where + ' Web fact source or currency mismatch');
    record = { facts: { [fact]: bound.value } };
  }
  assert(record?.facts && Object.hasOwn(record.facts, fact), where + ' missing approved fact ' + fact);
  const value = record.facts[fact];
  assert(read === 'amount' ? Number.isSafeInteger(value) : typeof value === unit, where + ' incompatible fact ' + fact);
  if (read === 'itemCount') assert(Number.isSafeInteger(value) && value > 0,
    where + ' needs a positive item count, use an explicit empty state for zero');
  assert(!plus || read === 'amount', where + ' only amounts support addition');
  return value;
}

export function sameLocator(a, b, locale) {
  const path = target => [...[target.within ?? []].flat(), target].map(item =>
    [item.role, (item.names?.[locale] ?? item.name ?? '').replace(/\s+/g, ' ')]);
  return JSON.stringify(path(a)) === JSON.stringify(path(b));
}

export function requireSource(brief, feature, source, where) {
  const links = brief?.assurance?.links?.filter(link => link.source === source);
  assert(links?.length === 1 && links[0].targets?.some(ref =>
    ref === feature || ref.startsWith(feature + '.')), where + ' source must trace to ' + feature);
  const rule = brief.assurance.rules?.find(rule => rule.feature === feature);
  assert(rule, where + ' missing assurance rule');
  return rule;
}

export function checkWebFacts(brief, paths, run) {
  if (!run.platforms?.includes('web') || !Array.isArray(brief?.assurance?.rules)) return;
  const used = new Set();
  for (const path of paths) for (const { target, expect } of path.steps) {
    if (expect?.fact && !expect.history && !expect.edge) used.add(target.feature + '/' + expect.fact);
  }
  for (const rule of brief.assurance.rules) {
    for (const key of Object.keys(rule.webFacts ?? {})) {
      assert(used.has(rule.feature + '/' + key), rule.feature + ' unused Web fact ' + key);
    }
  }
}

export function bindAssertions(id, steps, run, brief, identityFields = new Set()) {
  const captures = new Map();
  let actions = 0;
  for (const [i, step] of steps.entries()) {
    if (!passive(step.action)) actions++;
    if (!['capture', 'assert'].includes(step.action)) continue;
    const where = id + ' step ' + (i + 1);
    assert(run.protocolVersion >= 28, where + ' independent observations require protocol v28');
    if (step.read === 'itemCount') assert(run.protocolVersion >= 32, where + ' itemCount requires protocol v32');
    const unit = unitOf(step, where);
    if (step.action === 'capture') {
      assert(!captures.has(step.as), where + ' duplicate capture ' + step.as);
      captures.set(step.as, { unit, actions, used: identityFields.has(step.as) });
      continue;
    }
    const { target, source, expect } = step;
    const rule = requireSource(brief, target.feature, source, where);
    if (expect.fact) step.expected = resolveFact(step, rule, unit, where);
    const key = expect.sameAs ?? expect.plus;
    if (key) {
      const prior = captures.get(key);
      assert(prior && prior.actions < actions, where + ' needs an earlier capture across an action: ' + key);
      assert(prior.unit === unit, where + ' incompatible capture type or currency: ' + key);
      prior.used = true;
    }
  }
  for (const [key, prior] of captures) assert(prior.used, id + ' unused capture ' + key);
}
