import { z } from 'zod';
import { bindRecords, expandReloads, recordSchema, recordSteps } from './web-records.mjs';
import { assertionSteps, bindAssertions, checkWebFacts, outputRoles, passive, sameLocator } from './web-assertions.mjs';
import { inspectTables } from './decision-tables.mjs';
import { compileTableJourneys } from './decision-journeys.mjs';
import { planWebOutcomes, summarizeJourney } from './web-outcomes.mjs';
import { bindTransitions, checkInteractions, transitionSchema } from './web-transitions.mjs';
import { slug } from './scenario-schema.mjs';
import { assert } from './stage-files.mjs';

export const journeyGuide = `For each critical Web journey derive executable steps from the confirmed behavior before implementation. Reuse page.entry and page.controls with {state,role,name,within?}; give companion controls stable key slugs. Use critical:true on controls that must occur in a path. Name is the exact accessible name; optional names:{en,"zh-CN"} supplies translations for controls, ancestors or transfer fields. Use named regions to disambiguate repeated actions. Attach page.journeys:[{id,locale:"en"|"zh-CN",steps:[{feature,control?,action,...}]}] to the first step's feature. Reference any same-actor feature and its companion key in control, omit control for the primary entry. Actions: fill or value with a nonsecret example value, check a radio/checkbox/switch, click (supply parameters for transfer record keys), selectDate on a button with date:{daysFromToday:2,timeZone:"Asia/Shanghai",formats:["iso","long"]} or observe a visible enabled control. For dates choose formats from iso, long, short-weekday according to the product. Finish with observe or value on the resulting state. A transfer click must continue on its target feature and state. Set preview:true only when the initial steps can run on an isolated React prototype with local data. Never ask the user for selectors or include credentials. Inspect webCoverage for missing controls and paths; use representative paths for all critical behavior, preserve unrelated flows.`;

export const journeyAdapterGuide = `For event web-journey, the worker runs every action and assertion. Export async openJourney({actor,locale,route,state}) in tests/appfoundry/web-e2e.mjs. Return {page,close} with an isolated real Playwright page already at the requested app route, locale and initial state, and async close() to release the session. Set up only prerequisites, never run the journey or alter the DOM.`;

export const journeyViewGuide = `The worker checks roles, names, unique containers, route changes and selected values. For selectDate display one dialog with buttons or gridcells whose names begin with an accepted date and optional price suffix. Close the dialog after selection. Keep the trigger's accessible name stable and show the selected date in the declared format or in a visible time element with ISO datetime.`;

// A step references an approved control. There is no raw selector, script,
// arbitrary navigation target or application-authored success predicate.
const literal = z.string().trim().min(1).max(160);
const reference = { feature: slug, control: slug.optional() };
const calendar = z.strictObject({
  daysFromToday: z.int().min(-365).max(730),
  timeZone: z.string().min(1).max(64).refine(value => {
    try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
  }, 'Unknown time zone'),
  formats: z.array(z.enum(['iso', 'long', 'short-weekday'])).min(1).max(3),
});
const trigger = { ...reference, transition: transitionSchema };
const step = z.discriminatedUnion('action', [
  ...assertionSteps(reference),
  ...recordSteps(reference),
  z.strictObject({ ...reference, action: z.literal('observe'), absent: z.array(slug).min(1).max(16).optional() }),
  z.strictObject({ ...trigger, action: z.literal('check') }),
  z.strictObject({ ...trigger, action: z.literal('fill'), value: literal }),
  z.strictObject({ ...reference, action: z.literal('value'), value: literal }),
  z.strictObject({ ...trigger, action: z.literal('selectDate'), date: calendar }),
  z.strictObject({ ...trigger, action: z.literal('click'), parameters: z.record(slug, literal).optional() }),
]);
export const journeysSchema = z.array(z.strictObject({
  id: slug, locale: z.enum(['en', 'zh-CN']), preview: z.boolean().optional(),
  records: recordSchema, steps: z.array(step).min(2).max(40),
})).min(1).max(16);

const roles = {
  fill: ['textbox', 'combobox', 'searchbox', 'spinbutton'],
  value: ['textbox', 'combobox', 'searchbox', 'spinbutton'],
  check: ['radio', 'checkbox', 'switch'],
  click: ['button', 'link', 'tab'],
  selectDate: ['button'],
};

function validateStep(label, step, control, next, locale) {
  const { action, parameters = {} } = step;
  assert(!roles[action] || roles[action].includes(control.role), label + ' action is incompatible with ' + control.role);
  const keys = new Set();
  for (const part of [control, ...[control.within ?? []].flat()]) {
    const name = part.names?.[locale] ?? part.name ?? '';
    for (const match of name.matchAll(/\$\{([^}]*)\}/g)) keys.add(match[1]);
  }
  assert([...keys].every(key => Object.hasOwn(parameters, key) && control.transfer?.carry.some(f => f.key === key)) &&
    Object.keys(parameters).every(key => keys.has(key)), label + ' unbound or unused record parameter');
  if (control.transfer) {
    assert(action === 'click' && next?.feature === control.transfer.feature && next.state === control.transfer.state,
      label + ' must continue at the declared transfer destination');
  }
  if (next && control.pageId !== next.pageId) {
    assert(['click', 'openRecord'].includes(action), label + ' cross-page transition needs a click');
  }
  if (!next) assert(['observe', 'value', 'assert', 'records'].includes(action), label + ' missing final observation');
}

// An absence needs a visible anchor and a positive observation of the same
// control in another state. A typo or an empty page must never prove absence.
function bindAbsences(id, steps, resolved, index, locale, run) {
  for (const [i, { feature, absent }] of steps.entries()) {
    if (!absent) continue;
    const label = id + ' step ' + (i + 1);
    assert(run.protocolVersion >= 26, label + ' absence checks require protocol v26');
    assert(new Set(absent).size === absent.length, label + ' duplicate absent control');
    const anchor = resolved[i].target;
    const controls = absent.map(key => {
      const other = index.get(feature + '/' + key);
      assert(other?.companion, label + ' unknown companion control ' + key);
      assert(other.state !== anchor.state, label + ' absent control belongs to the observed state: ' + key);
      assert(!sameLocator(anchor, other, locale), label + ' absent control matches its anchor: ' + key);
      assert(resolved.some(({ action, target }, j) => target.id === other.id && ['observe', 'value', 'assert'].includes(action) &&
        resolved.slice(Math.min(i, j) + 1, Math.max(i, j)).some(s => !passive(s.action))),
      label + ' must also observe ' + key + ' across an action in this journey');
      return other;
    });
    resolved[i].target = { ...anchor, absent: controls };
  }
}

// Compile before implementation. The materialized plan, unlike the summary,
// carries exact roles, accessible names, container chains and transfer fields.
export function compileJourneys(rows, entries, run, brief, tables = inspectTables(brief, run, rows)) {
  assert(run.protocolVersion >= 28 || !entries.some(c => outputRoles.includes(c.role)), 'Output control roles require protocol v28');
  const pages = rows.filter(row => row.platform === 'web' && row.page);
  const declared = rows.filter(row => row.page?.journeys);
  assert(run.protocolVersion >= 26 || !entries.some(c => ['region', 'dialog'].includes(c.role)),
    'Region and dialog observations require protocol v26');
  if (!declared.length) {
    checkWebFacts(brief, [], run);
    checkInteractions(rows, [], run, brief);
  }
  const extended = entries.some(c => c.key || c.critical || c.names || c.role === 'heading' || [c.within ?? []].flat().some(a => a.names) ||
    c.transfer?.carry.some(f => f.from.names || f.to.names));
  if (!declared.length && !extended && (!(run.protocolVersion >= 24) || !pages.length)) return {};
  assert(run.protocolVersion >= 24, 'Web journeys require protocol v24');
  const byFeature = new Map(pages.map(row => [row.id, row]));
  const index = new Map(), addressed = new Set(), covered = new Set();
  for (const control of entries) {
    const key = control.feature + '/' + (control.key ?? '');
    if (!control.companion || control.key) {
      assert(!index.has(key), 'Duplicate control key ' + key);
      index.set(key, control);
      if (!control.companion) index.set(control.feature + '/', control);
    }
    assert(!control.critical || !control.companion || control.key, control.id + ' critical companion requires a stable key');
    addressed.add(control.feature);
  }
  const journeys = [], ids = new Set();
  for (const owner of declared) {
    assert(byFeature.has(owner.id), owner.id + ' journeys require a Web page');
    for (const declaration of owner.page.journeys) {
      const { id, locale, preview, records } = declaration;
      const steps = expandReloads(declaration, run);
      assert(!ids.has(id), 'Duplicate Web journey ' + id);
      ids.add(id);
      assert(steps[0].feature === owner.id, id + ' must begin on its owner feature');
      assert(steps.some(s => !passive(s.action)), id + ' needs an action');
      const flowIds = new Set();
      const resolved = steps.map(({ feature, control, absent, ...operation }, i) => {
        const ref = feature + '/' + (control ?? '');
        const target = index.get(ref);
        assert(target, id + ' step ' + (i + 1) + ' unknown Web control ' + ref);
        assert(target.actor === owner.actor, id + ' cannot change actors at ' + feature);
        flowIds.add(byFeature.get(feature).flowId);
        covered.add(target.id);
        return { ...operation, target };
      });
      resolved.forEach(({ target, ...op }, i) =>
        validateStep(id + ' step ' + (i + 1), op, target, resolved[i + 1]?.target, locale));
      // Assurance is scoped to the current change. Do not rebind an unrelated
      // old path to a different PRD that happens to reuse its source numbers.
      const active = run.mode !== 'incremental' || run.protocolVersion < 28 ||
        [...flowIds].some(flow => brief.changedFlowIds.includes(flow));
      bindAbsences(id, steps, resolved, index, locale, run);
      const used = bindRecords(id, records, resolved, brief, locale, active);
      if (active) bindAssertions(id, resolved, run, brief, used);
      if (active) bindTransitions(id, resolved, run, brief, locale);
      const path = { id, owner: owner.id, actor: owner.actor, locale, flowIds: [...flowIds], steps: resolved };
      if (!active) path.inactive = true;
      if (preview && active) path.preview = true;
      journeys.push(path);
    }
  }
  const { waiting, generated } = compileTableJourneys(tables, rows, entries, journeys);
  for (const path of generated) {
    assert(!ids.has(path.id), 'Duplicate Web journey ' + path.id);
    ids.add(path.id);
    for (const step of path.steps) covered.add(step.target.id);
    journeys.push(path);
  }
  // Keep unresolved cross-page bindings visible in unvisited. A pending
  // decision already blocks approval. Enforce critical controls again as
  // soon as the answer is applied, including when derivation is skipped.
  if (run.protocolVersion >= 32) {
    for (const owner of pages.filter(p => p.decisions?.['web-record-recall']?.source === 'open')) {
      const pending = new Set([owner.id]);
      for (const { source, targets } of brief.assurance?.links ?? []) {
        if (!source.startsWith('prd-') || !targets?.includes(owner.id)) continue;
        for (const target of targets) if (byFeature.get(target)?.flowId === owner.flowId) pending.add(target);
      }
      for (const e of entries) if (pending.has(e.feature)) waiting.add(e.id);
    }
  }
  const missing = entries.filter(e => e.critical && !covered.has(e.id) && !waiting.has(e.id));
  assert(!missing.length, 'Critical controls missing from Web journeys: ' + missing.map(e => e.id).join(', '));
  const webCoverage = {
    features: pages.length, withControls: addressed.size,
    missingFeatures: pages.filter(r => !addressed.has(r.id)).map(r => r.id),
    controls: entries.length, inJourneys: covered.size,
    unvisited: entries.filter(e => !covered.has(e.id)).map(e => e.id),
    journeys: journeys.map(summarizeJourney),
  };
  const webJourneys = journeys.filter(path => !path.inactive);
  if (declared.length) {
    checkWebFacts(brief, webJourneys, run);
    checkInteractions(rows, webJourneys, run, brief);
  }
  const webOutcomes = run.protocolVersion >= 28 && planWebOutcomes(pages, addressed, webJourneys, run, brief);
  return { webCoverage, ...(webOutcomes && { webOutcomes }), ...(webJourneys.length && { webJourneys }) };
}
