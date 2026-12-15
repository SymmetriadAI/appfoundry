import { assert, describes, isSlug } from './stage-files.mjs';
import { experienceIntent } from './web-experience.mjs';
import { surfaceText, termMatcher } from './design-intent.mjs';

export const landingAuditPath = '.appfoundry/landing-motion.mjs';
export const motionPlanPath = '.appfoundry/motion-plan.json';
export const plansLandingMotion = run => run.protocolVersion >= 31 && run.mode === 'new' &&
  run.platforms.includes('web') && !run.legacyMotionReplay;

export const motionPlanning = [
  'For EACH Web landing page record motionPlan:{steps:[{id,trigger,pattern,durationMs,intent}]} in pages.json. Choose up to three representative moments, use globally unique lowercase slug IDs of at most 48 characters. Keep product transitions under the separate experience rules.',
  'Use trigger "switch" for a reversible local change between two visible module states, "scroll" for a reveal below the initial viewport at both widths. Use pattern "move" (transform), "fade" (opacity), or "instant" (a deliberate cut). Give an explicit intent about attention, direction, what stays put and the user result. Budget 100–700 ms for motion, 0 for instant. Include a switch for requested module changes. Include a scroll for requested section reveals. Prefer one meaningful change over ambient movement. Never add fake controls.',
  'Cover meaningful module changes by default. On a longer narrative page without a switch, consider a scroll reveal at the handoff to the key result. If no suitable motion exists use {steps:[],staticReason:"specific justification"}. Also provide staticReason for an entirely instant plan. Respect explicit static requests. An explicit landing animation request requires a moving or fading step. Reduced motion must always settle immediately.',
].join(' ');

export const motionImplementation = [
  'Implement the exact landing motionPlan in pages.json. For each step mark ONE persistent visible content wrapper data-af-scene="<id>". Animate it or a visible child data-af-motion="<id>" using transform/translate/scale/rotate for move or opacity for fade. Never animate the controls to stand in for content. Keep the moving node visible. Honor durationMs, use purposeful easing and instantaneous reduced motion.',
  'For a switch set data-af-view on the wrapper to a different stable value for each state. Its rendered text must change. Mark the actual non-navigating forward and return controls data-af-next="<id>" and data-af-back="<id>". Both controls must remain operable during the transition. Reverse direction on return, restore the original content and handle immediate reversal. For scroll place the scene below the fold, reveal it when scrolled into view. Start each probe from a fresh initial view.',
].join(' ');

export const motionTesting = 'For each kind:"landing" interaction in frozen acceptance.json call await recordLandingMotion(page,step.id) imported from .appfoundry/landing-motion.mjs in the last web-e2e covering the landing case and flow. Use a fresh signed-out page at step.width (1440x900 or 390x844) and the original route for each ID and each prefers-reduced-motion mode (no-preference and reduce). It operates the controls, scrolls, samples and writes the evidence. Do not pass landing interactions to recordInteraction.';

export function landingPlans(run, catalog, brief, product) {
  if (!plansLandingMotion(run)) return [];
  const landings = catalog.pages.filter(p => p.platform === 'web' && p.surface === 'landing');
  if (!landings.length) return [];
  const ids = new Set();
  const input = [run.idea, ...(run.conversation ?? []).flatMap(r => r.answers?.map(a => a.answer) ?? []), product].join('\n');
  const request = run.protocolVersion >= 33 ? surfaceText(input, 'landing') : input;
  const mixed = catalog.pages.some(p => p.platform === 'web' && p.surface === 'product');
  const match = termMatcher(request);
  const reveal = ['scroll reveal', 'scroll entrance', '滚动入场', '滚动显现'].some(term => match(term) > 0);
  const targeted = run.protocolVersion >= 33
    ? /动效|动画|转场|淡入|过渡效果|滚动入场|滚动显现|motion|animat|transition|reveal|fade in/i.test(surfaceText(input, 'landing', { explicit: true }))
    : /(?:落地页|官网|公开页|landing page|marketing page|home ?page).{0,50}(?:动效|动画|转场|淡入|过渡效果|motion|animat|transition|reveal)/i.test(request);
  const plans = landings.map(page => {
    const { id, motionPlan } = page;
    const steps = motionPlan?.steps;
    assert(Array.isArray(steps) && steps.length <= 3, id + ' requires a motionPlan with 0–3 steps. ' + motionPlanning);
    const flowIds = new Set(page.flowIds);
    const scoped = { ...brief, flows: brief.flows.filter(flow => flowIds.has(flow.id)) };
    const { staticOnly, motionRequested } = experienceIntent(run, scoped, product, 'landing');
    for (const step of steps) {
      assert(isSlug(step?.id) && step.id.length <= 48 && !ids.has(step.id), 'Duplicate or invalid landing motion ID on ' + id);
      ids.add(step.id);
      assert(['switch', 'scroll'].includes(step.trigger) && ['move', 'fade', 'instant'].includes(step.pattern) &&
        Number.isInteger(step.durationMs) && (step.pattern === 'instant' ? step.durationMs === 0 :
          step.durationMs >= 100 && step.durationMs <= 700) && describes(step.intent) && step.intent.length <= 400,
      'Invalid landing motion ' + step.id + '. ' + motionPlanning);
    }
    const active = steps.some(s => s.pattern !== 'instant');
    assert(active || (describes(motionPlan.staticReason) && motionPlan.staticReason.length <= 400),
      id + ' needs a concrete staticReason for no animation.');
    assert(!staticOnly || !active, id + ' must respect the explicit static request.');
    const local = mixed && experienceIntent({ ...run, idea: '', conversation: [] }, { flows: scoped.flows }, '', 'landing').motionRequested;
    return { pageId: id, steps, ...(!active && { staticReason: motionPlan.staticReason }),
      motionRequested: !staticOnly && (local || ((motionRequested || reveal) && (!mixed || targeted))) };
  });
  // A global request can be met on one representative landing, not every legal or support page.
  if (plans.some(p => p.motionRequested)) {
    const animated = plans.flatMap(p => p.steps.filter(s => s.pattern !== 'instant'));
    assert(animated.length, 'Explicit landing motion needs a visible change in motionPlan.');
    if (/(?:模块|步骤|阶段|标签页).{0,15}(?:切换|转场)|(?:switch|transition)(?:ing|s)? (?:between )?(?:steps|tabs|modules)/i.test(request)) {
      assert(animated.some(s => s.trigger === 'switch'), 'Plan a reversible switch for the requested module transition.');
    }
    if (reveal || /滚动.{0,18}(?:转场|进入|淡入)|scroll[- ]transition/i.test(request)) {
      assert(animated.some(s => s.trigger === 'scroll'), 'Plan a scroll step for the requested reveal.');
    }
  }
  return plans.map(({ pageId, steps, staticReason }) => ({ pageId, steps, ...(staticReason && { staticReason }) }));
}

export function landingInteractions(plans, acceptance, catalog) {
  let budget = 3;
  return plans.flatMap(({ pageId, steps }) => {
    const entry = acceptance.cases.find(item => item.landing?.pageId === pageId);
    assert(entry, 'No landing case for ' + pageId);
    const page = catalog.pages.find(p => p.id === pageId);
    const flowId = entry.flowIds.find(id => page.flowIds.includes(id));
    assert(flowId, 'No shared flow for landing case ' + pageId);
    return steps.flatMap(({ id, trigger, pattern, durationMs, intent }) => [1440, 390].map(width => ({
      id: 'landing-' + id + '-' + width, pageId, route: page.route, caseId: entry.id, flowId,
      region: id, kind: 'landing', trigger, pattern, durationMs, intent, width, animated: pattern !== 'instant',
      frameAudit: pattern !== 'instant' && budget-- > 0 ? 'capture' : 'timing',
    })));
  });
}
