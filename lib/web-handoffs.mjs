import { z } from 'zod';
import { slug } from './scenario-schema.mjs';
import { assert } from './stage-files.mjs';

export const handoffSchema = z.array(z.strictObject({
  id: slug, entity: slug, source: slug,
  legs: z.array(z.strictObject({ journey: slug, identity: slug })).min(2).max(8),
})).min(1).max(32);

export const handoffGuide = [
  'For a confirmed cross-role Web handoff of the same record, add assurance.webHandoffs:[{id,entity,source,legs:[{journey,identity},...]}]. Never infer shared access from an entity name alone.',
  'Link one explicit source clause to the participating features. Use a separate active page.journeys path per role, in order, with a real business action by the first writer. Each path also runs alone. identity names an as key from capture of a nonsecret, visible, stable record identifier (read text or value), verified with assert sameAs across an action on that feature. After the action independently assert a signed fact about the resulting record on that feature. All identity features must have the same entity, access allow for their own actor and links to source. Avoid titles shared by different items. Use separate scenarios for denied roles.',
].join(' ');

export const handoffAdapterGuide = [
  'For event web-handoff export async openHandoff({id,entity,viewport}) in tests/appfoundry/web-e2e.mjs. Prepare one fresh shared data set for the entire handoff, before the first action. Return {openActor,close}.',
  'For each call to async openActor({actor,locale,route,state,viewport}) sign in the named role in a FRESH isolated browser context, open its real app page at the requested viewport, and return {page,close} like openJourney. Do not reset data, copy other sessions, inject outcomes or perform the actions. Keep the same store through all roles including returning roles. Release all resources in close(). The worker executes the signed journeys and compares the actual record identities.',
].join(' ');

// A shared entity name or workspace layout never confers access. Demand a
// signed link to all participating features and reuse only active journeys.
export function compileHandoffs(brief, run, rows, journeys = []) {
  if (!brief.assurance?.webHandoffs) return [];
  assert(run.protocolVersion >= 33 && run.platforms.includes('web'), 'Web handoffs require protocol v33.');
  const paths = new Map(journeys.filter(path => !path.inactive).map(path => [path.id, path]));
  const features = new Map(rows.map(row => [row.id, row]));
  const ids = new Set();
  return handoffSchema.parse(brief.assurance.webHandoffs).map(({ id, entity, source, legs }) => {
    assert(!ids.has(id) && !paths.has(id), 'Duplicate Web handoff or journey ' + id);
    ids.add(id);
    const link = brief.assurance.links.find(link => link.source === source);
    const flows = new Set();
    let lastActor;
    const bound = legs.map(({ journey, identity }, index) => {
      const label = id + ' leg ' + (index + 1);
      const path = paths.get(journey);
      assert(path && path.actor !== lastActor, label + ' needs an active journey for a different actor.');
      const step = path.steps.find(s => s.action === 'capture' && s.as === identity);
      assert(step && ['text', 'value'].includes(step.read) && path.steps.some(s =>
        s.action === 'assert' && s.expect.sameAs === identity), label + ' needs a rechecked record identity.');
      const feature = step.target.feature;
      const next = path.steps.slice(path.steps.indexOf(step) + 1);
      const action = next.findIndex(s => s.target.feature === feature &&
        ['click', 'check', 'fill', 'selectDate', 'openRecord', 'reload'].includes(s.action));
      const after = next.slice(action + 1).filter(s => s.target.feature === feature && s.action === 'assert');
      assert(action >= 0 && after.some(s => s.expect.sameAs === identity) && after.some(s => s.expect.fact),
        label + ' must recheck the identity and a signed result after acting on the same feature.');
      const row = features.get(feature);
      assert(row?.rule?.entity === entity && row.actor === path.actor && row.rule.access[path.actor] === 'allow' &&
        link?.targets?.some(key => key === feature || key.startsWith(feature + '.')),
      label + ' needs an authorized, source-linked feature on ' + entity);
      if (!index) assert(row.rule.effects[entity] === 'write' && next.some(s =>
        s.target.feature === feature && ['click', 'check', 'fill', 'selectDate'].includes(s.action)),
      label + ' must exercise the initial writer.');
      lastActor = path.actor;
      path.flowIds.forEach(flow => flows.add(flow));
      return { journey, identity, actor: path.actor, feature };
    });
    return { id, entity, source, legs: bound, flowIds: [...flows] };
  });
}
