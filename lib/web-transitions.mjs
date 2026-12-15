import { z } from 'zod';
import { slug } from './scenario-schema.mjs';
import { assert } from './stage-files.mjs';
import { passive, requireSource, sameLocator } from './web-assertions.mjs';

export const transitionSchema = z.strictObject({
  from: slug, event: slug, source: slug, model: z.literal('page').optional(),
}).optional();
export const interactionSchema = z.strictObject({
  initial: slug,
  transitions: z.array(z.strictObject({ from: slug, event: slug, to: slug })).min(1).max(256),
}).optional();
export const transitionGuide = 'Bind a visible machine change to a click, check, selectDate or fill with transition:{from,event,source}. Reference its own feature.machine and a linked source. Put an observe or assert witness for the resulting observable state immediately after the action. Prove a change with a before/after absence pair or opposing fact assertions on the same reading. Verify recovery and stale results on return. For repeatable UI modes such as switching tabs use page.interaction:{initial,transitions:[{from,event,to}]} with page state IDs and transition:{model:"page",from,event,source}. Start in the initial state and cover every declared edge with a visible change. Keep terminal business lifecycles separate. Never name an unobserved state change.';

// A repeatable page interaction can return to its starting state. It has
// no terminal business outcome and cannot create service-side effects.
// Every declared edge must be exercised from the initial state in a path.
export function checkInteractions(rows, journeys, run, brief) {
  const covered = new Set();
  for (const path of journeys) for (const { transition: t, target } of path.steps) {
    if (t?.model === 'page') covered.add([target.feature, t.from, t.event, t.to].join('/'));
  }
  for (const { page, id, platform, flowId } of rows) {
    if (!page?.interaction) continue;
    assert(run.protocolVersion >= 28 && platform === 'web', id + ' interactions require a v28 Web page');
    const { initial, transitions } = page.interaction;
    assert(page.states.includes(initial), id + ' unknown initial interaction state');
    const edges = new Set();
    for (const { from, event, to } of transitions) {
      const key = [id, from, event].join('/');
      assert(page.states.includes(from) && page.states.includes(to) && from !== to, key + ' needs distinct page states');
      assert(!edges.has(key), key + ' ambiguous interaction');
      edges.add(key);
      if (run.mode !== 'incremental' || brief.changedFlowIds.includes(flowId)) {
        assert(covered.has(key + '/' + to), key + ' missing a witnessed interaction');
      }
    }
  }
}

// A state name is not browser evidence. Require a change on one side of
// this action, without borrowing observations across intervening actions.
function witness(steps, i, locale) {
  const after = steps[i + 1];
  const { feature, state } = steps[i].target;
  const present = (step, other) => step.target.absent?.some(control => control.id === other.target.id);
  for (let j = i; j >= 0 && (j === i || passive(steps[j].action)); j--) {
    const before = steps[j];
    if (before.target.feature !== feature || before.target.state !== state) continue;
    if (present(before, after)) return { before: j + 1, change: 'appeared' };
    if (present(after, before)) return { before: j + 1, change: 'disappeared' };
    if (before.action === 'assert' && after.action === 'assert' &&
      before.expect.fact && after.expect.fact && !before.expect.plus && !after.expect.plus &&
      before.read === after.read && before.currency === after.currency && before.label === after.label &&
      sameLocator(before.target, after.target, locale) && before.expected !== after.expected) {
      return { before: j + 1, change: 'changed' };
    }
  }
}

export function bindTransitions(id, steps, run, brief, locale) {
  if (!steps.some(step => step.transition)) return;
  assert(run.protocolVersion >= 28, id + ' visible transitions require protocol v28');
  const features = new Map(brief.flows.flatMap(flow => (flow.features ?? []).map(f => [f.id, f])));
  const cursor = new Map();
  for (const [i, step] of steps.entries()) {
    const where = id + ' step ' + (i + 1);
    const { target, transition } = step;
    const feature = target.feature;
    const previous = cursor.get(feature);
    assert(!previous || previous.state === target.state, where + ' changed observable state without a transition');
    if (!transition) continue;
    const { from, event, source, model } = transition;
    const rule = requireSource(brief, feature, source, where);
    assert(!previous || (previous.model === model && previous.to === from), where + ' discontinuous machine path');
    const item = features.get(feature);
    const machine = model === 'page' ? item?.page?.interaction : item?.machine;
    const edge = machine?.transitions.find(t => t.from === from && t.event === event);
    assert(edge?.to && edge.to !== from, where + ' requires an accepted machine change');
    if (model === 'page' && !previous) {
      assert(from === machine.initial && steps.slice(0, i).every(s =>
        s.target.feature !== feature || s.target.state === from), where + ' start in the initial interaction state');
    }
    const state = key => model === 'page' ? key : rule.observable?.[key];
    const next = steps[i + 1];
    assert(state(from) === target.state, where + ' trigger does not match the source state');
    assert(next?.target.feature === feature && ['observe', 'assert', 'value'].includes(next.action) &&
      next.target.state !== target.state && state(edge.to) === next.target.state,
    where + ' observe the mapped destination immediately after the action');
    const proof = witness(steps, i, locale);
    assert(proof, where + ' prove a visible change across this action');
    step.transition = { ...transition, to: edge.to, ...proof };
    cursor.set(feature, { model, to: edge.to, state: next.target.state });
  }
}
