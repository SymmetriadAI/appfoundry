import { designQuery, prefersStatic, surfaceText, termMatcher } from './design-intent.mjs';
import { assert, describes, isSlug, parseIds } from './stage-files.mjs';

// Apply only to newly authored product views. Retained pages and existing
// frozen manifests must remain replayable without any new fields or files.
export const usesExperience = run => run.protocolVersion >= 13 && run.platforms.includes('web');
export const productPages = (catalog, run) => catalog.pages.filter(page =>
  page.platform === 'web' && page.surface === 'product' &&
  (run.mode !== 'incremental' || catalog.changedPageIds.includes(page.id)));

const navTerms = ['常驻左栏', '常驻侧边栏', '固定侧栏', 'persistent sidebar', '侧栏', '侧边栏', '左栏', 'sidebar', 'side navigation'];
function navigation(query) {
  const match = termMatcher(query);
  if (navTerms.some(term => match(term) < 0) || /(?:只用|仅用)顶部导航|top navigation only/i.test(query)) return 'off';
  if (['常驻左栏', '常驻侧边栏', '固定左侧导航', 'persistent sidebar', 'persistent left navigation'].some(t => match(t) > 0)) return 'required';
  const workspace = ['项目看板', '工作台', '工作站', 'workbench', 'operator console', 'multi-project workspace'].some(t => match(t) > 0)
    || /历史项目.*生成记录|项目历史.*运行记录/.test(query);
  const repeat = /反复|频繁|来回|跨项目|多对象|切换(?:不同|多个)?(?:项目|对象|运行|工单|会话|文档)|frequent(?:ly)?|switch (?:between |among )?(?:projects|records|threads|tickets|documents)/i.test(query);
  const context = /保留.*(?:上下文|选中|位置)|历史|记录|详情|对照|比较|多视图|keep (?:the )?(?:selection|context)|history|details?|compare|multiple views/i.test(query);
  return (workspace && (repeat || context)) || (repeat && context) ? 'required' : 'auto';
}

// Accessibility instructions about one media mode do not prohibit normal motion.
const normalMode = text => text.split(/[。！？\n.!?；;]|(?:，|,|\band\b|并且?)\s*(?=(?:respect|support|honor|under|with|for|遵守|支持|尊重|减弱|减少|prefers-reduced-motion))/i)
  .filter(clause => !/prefers-reduced-motion|reduced[- ]motion|减弱动态|减少动态|减少动效/i.test(clause)).join('\n');

export function experienceIntent(run, brief, product = '', surface = 'product') {
  const user = [run.idea, ...(run.conversation ?? []).flatMap(r => r.answers?.map(a => a.answer) ?? [])].filter(Boolean).join('\n');
  const scopeText = text => run.protocolVersion >= 33 ? surfaceText(text, surface) : text;
  const scope = scopeText(designQuery(product, brief));
  const requested = navigation(scopeText(user));
  const nav = requested === 'auto' ? navigation(scope) : requested;
  const intent = normalMode(scopeText(user)), content = normalMode(scope);
  const match = termMatcher(intent + '\n' + content);
  const motionRequested = ['动画', '动效', '转场', '过渡效果', '淡入', '淡出', 'animation', 'animations', 'animated',
    'animate', 'transition', 'transitions', 'fade in', 'fade out', 'motion'].some(term => match(term) > 0);
  const still = input => prefersStatic(input) || (run.protocolVersion >= 33 && /\b(?:stay|keep|remain|be)\s+(?:(?:the )?\w+\s+)?static\b/i.test(input));
  return { nav, staticOnly: still(intent) || still(content), motionRequested };
}

const uniqueSlugs = items => Array.isArray(items) && items.every(isSlug) && new Set(items).size === items.length;

function validateTransitionFlows(page, step) {
  if (step.flowIds === undefined) return;
  assert(step.id && uniqueSlugs(step.flowIds) && step.flowIds.length && step.flowIds.every(id => page.flowIds.includes(id)),
    page.id + ' transition ' + step.id + ' needs distinct flowIds from its source page.');
}

// Produce review candidates, not failures. A table that lets an operator
// search or compare a graph is different from a second read-only dump.
export function regionCandidates(regions) {
  const seen = new Map(), pairs = [];
  for (const { id, shows, actions = [] } of regions) {
    const key = JSON.stringify([[...shows].sort(), [...actions].sort()]);
    if (seen.has(key)) pairs.push([seen.get(key), id]);
    else seen.set(key, id);
  }
  return pairs;
}

function selectionFor(page, run) {
  if (page.workspaceSelection === undefined) return 'selected';
  assert(run.protocolVersion >= 27 && page.workspace && ['none', 'selected'].includes(page.workspaceSelection),
    page.id + ' workspaceSelection requires a v27 workspace and either none or selected.');
  assert(page.workspaceSelection !== 'none' || !Array.isArray(page.transitions) || !page.transitions.some(t => t?.kind === 'object'),
    page.id + ' object switches require a selected record.');
  return page.workspaceSelection;
}

export function validateExperience(catalog, run, brief, product) {
  if (!usesExperience(run)) return;
  const pages = productPages(catalog, run);
  if (!pages.length) return;
  const relevant = run.protocolVersion >= 33 ? { ...brief, flows: brief.flows.filter(flow =>
    pages.some(page => page.flowIds.includes(flow.id))) } : brief;
  const { nav } = experienceIntent(run, relevant, product);
  const ids = new Set(), workspaces = new Map();
  for (const page of pages) {
    const { id, workspace, transitions, regions } = page;
    selectionFor(page, run);
    const names = parseIds(regions, id + '.regions');
    for (const region of regions) {
      assert(describes(region.question) && uniqueSlugs(region.shows) && region.shows.length &&
        uniqueSlugs(region.actions ?? []), id + ' needs regions with question, shows:[semantic-id], optional actions:[id].');
    }
    const flows = brief.flows.filter(flow => page.flowIds.includes(flow.id));
    const { staticOnly } = experienceIntent(run, run.protocolVersion >= 33 ? { ...brief, flows } : brief, product);
    if (nav !== 'off' && navigation(designQuery('', { flows })) === 'required' && !describes(page.outsideWorkspace)) {
      assert(workspace, id + ' needs a persistent workspace. Reuse the same workspace ID across its related views.');
    }
    if (workspace !== undefined) {
      assert(isSlug(workspace) && nav !== 'off' && !page.outsideWorkspace, id + ' has an invalid or explicitly excluded workspace.');
      if (!workspaces.has(workspace)) workspaces.set(workspace, []);
      workspaces.get(workspace).push(page);
    }
    assert(Array.isArray(transitions) && transitions.length, id + ' needs a representative transition or a justified static result.');
    for (const step of transitions) {
      if (run.protocolVersion >= 27 && step) validateTransitionFlows(page, step);
      const none = step?.pattern === 'none';
      if (none && !step.id) {
        assert(!workspace && transitions.length === 1 && page.primaryAction === null && describes(step.reason) && !step.to,
          id + ' may omit a probe only for a non-interactive view with a reason.');
        continue;
      }
      const label = id + ' transition ' + (step?.id ?? '#' + (transitions.indexOf(step) + 1));
      assert(isSlug(step?.id) && !ids.has(step.id), label + ' needs a globally unique slug id.');
      assert(isSlug(step.pattern), label + ' needs a pattern slug.');
      assert(['object', 'view', 'local'].includes(step.kind), label + ' needs kind object, view or local.');
      assert(step.kind !== 'object' || workspace,
        label + ' uses kind object without a workspace. Use local for in-page changes or view for navigation.');
      for (const field of ['trigger', 'interrupt', 'reduced']) {
        assert(describes(step[field]), label + ' needs a description for ' + field + '.');
      }
      assert(names.has(step.region), label + ' needs a region from this page.');
      assert(uniqueSlugs(step.preserve) && step.preserve.every(key => names.has(key) && key !== step.region),
        label + ' needs preserve to list distinct regions on this page excluding ' + step.region + '.');
      ids.add(step.id);
      assert(none ? describes(step.reason) && (staticOnly || (step.kind === 'local' && !step.to)) : !staticOnly,
        id + ' must respect the static preference or animate its key navigation. Give a reason for none.');
      if (step.to !== undefined) {
        const target = catalog.pages.find(other => other.id === step.to && other.platform === 'web');
        assert(step.kind === 'view' && target && target.id !== id && (!workspace || target.workspace === workspace) &&
          (!pages.includes(target) || [step.region, ...step.preserve].every(key => target.regions?.some(r => r.id === key))),
          id + ' needs a real destination within the same workspace.');
      }
    }
  }
  // For an incremental change don't require an unrelated historical workspace
  // to be reauthored when only a separate form was touched.
  if (nav === 'required' && run.mode !== 'incremental') {
    assert(workspaces.size, 'Recurring object navigation requires a persistent workspace on the affected product pages.');
  }
  for (const [key, members] of workspaces) {
    const linked = new Set(members.flatMap(page => page.flowIds));
    assert(pages.every(page => page.workspace === key || describes(page.outsideWorkspace) || !page.flowIds.some(id => linked.has(id))),
      key + ' must retain its sidebar across views of the same workbench flow.');
    const steps = members.flatMap(page => page.transitions);
    assert(steps.some(s => s.kind === 'object'), key + ' needs an A → B → A object switch.');
    if (members.length > 1) {
      assert(steps.some(s => s.kind === 'view' && s.to), key + ' needs a view change preserving the sidebar.');
    }
  }
}

// A flow often spans several screens. Bind to the source of the action,
// even when the destination has a UI case earlier in the list.
function bindUiCases(run, catalog, cases) {
  const ui = cases.filter(c => c.platform === 'web' && c.kind === 'ui' &&
    !/^(brand-logo-web|web-i18n-)/.test(c.id));
  const sharesFlow = (c, page) => c.flowIds.some(id => page.flowIds.includes(id));
  if (!(run.protocolVersion >= 27)) return page => {
    const owner = ui.find(c => sharesFlow(c, page));
    assert(owner, 'Link a Web UI acceptance case to the affected flows on ' + page.id + '.');
    return { caseId: owner.id, flowId: owner.flowIds.find(id => page.flowIds.includes(id)) };
  };
  const pages = catalog.pages.filter(p => p.platform === 'web');
  const owners = new Map();
  for (const c of ui) {
    const related = pages.filter(p => sharesFlow(c, p));
    if (c.pageIds !== undefined) {
      assert(uniqueSlugs(c.pageIds) && c.pageIds.length && c.pageIds.every(id => related.some(p => p.id === id)),
        c.id + ' pageIds must name distinct Web pages in the case flows');
    }
    const sources = c.pageIds ? related.filter(p => c.pageIds.includes(p.id)) :
      related.filter(p => p.surface === 'product');
    if (c.transitionIds !== undefined) {
      assert(c.pageIds && uniqueSlugs(c.transitionIds) && c.transitionIds.length &&
        c.transitionIds.every(id => sources.some(p => p.transitions?.some(t => t.id === id))),
      c.id + ' transitionIds must name distinct transitions on its declared pageIds');
    }
    owners.set(c, c.pageIds || sources.length === 1 ? sources : []);
  }
  return (page, step) => {
    validateTransitionFlows(page, step);
    const candidates = ui.filter(c => owners.get(c).includes(page) && (!c.transitionIds || c.transitionIds.includes(step.id)));
    const explicit = candidates.filter(c => c.transitionIds);
    const eligible = candidates.filter(c => !step.flowIds || step.flowIds.every(id => c.flowIds.includes(id)));
    assert(explicit.every(c => eligible.includes(c)), page.id + ' transition ' + step.id + ' conflicts with its UI case flowIds.');
    const scoped = eligible.filter(c => c.pageIds);
    const best = explicit.length ? explicit : scoped.length ? scoped : eligible;
    assert(best.length === 1, page.id + ' transition ' + step.id + ' needs one UI case. ' +
      'Declare pageIds and use transitionIds to disambiguate cases on the same page.');
    const [owner] = best;
    const shared = owner.flowIds.filter(id => page.flowIds.includes(id));
    assert(step.flowIds || shared.length === 1, page.id + ' transition ' + step.id +
      ' shares several flows with ' + owner.id + '. Declare its flowIds or narrow the UI case.');
    return { caseId: owner.id, flowIds: (step.flowIds ?? shared).toSorted() };
  };
}

export function planInteractions(run, brief, product, catalog, acceptance) {
  if (!usesExperience(run)) return [];
  const pages = productPages(catalog, run);
  if (!pages.length) return [];
  const select = bindUiCases(run, catalog, acceptance.cases);
  const plan = [];
  for (const page of pages) {
    const from = selectionFor(page, run);
    for (const step of page.transitions.filter(item => item.id)) {
      const binding = select(page, step);
      const target = catalog.pages.find(p => p.id === step.to);
      const to = target ? selectionFor(target, run) : from;
      plan.push({ id: step.id, ...binding,
        pageId: page.id, route: page.route, ...(target && { destination: target.route }),
        kind: step.kind, trigger: step.trigger, region: step.region, preserve: step.preserve,
        ...(page.workspace && (from === 'none' || to === 'none') && { selection: { from, to } }),
        workspace: page.workspace, animated: step.pattern !== 'none' });
    }
  }
  if (run.protocolVersion >= 29) {
    // Bound the number of screenshots sent for review. All transitions still receive timing probes.
    let budget = 3;
    for (const step of plan) {
      step.frameAudit = step.animated && budget > 0 ? 'capture' : 'timing';
      if (step.frameAudit === 'capture') budget--;
    }
  }
  return plan;
}

export const experienceGuide = {
  discovery: [
    'For forms that stay editable during a request, identify the inputs it depends on and what a later edit invalidates. Clarify consequential choices left open by the product.',
    'Identify recurring object switching, cross-view work and retained context from actual use, not ToB or charts.',
    'For a workbench include one representative A → B → A comparison across views in the existing flows.',
    'Respect explicit exclusions.',
    'Do not add new human gates or unrelated features.',
  ].join(' '),
  design: [
    'Plan stable regions before screens.',
    'Mentally remove each block. Merge it unless it answers a different question or enables a new action.',
    'No raw internal IDs as primary copy, duplicate relationship dumps, or repetitive headings.',
    'Preserve mutually exclusive, searchable, accessible or diagnostic alternatives.',
  ].join(' '),
  screens: [
    'On each affected Web product page add regions:[{id,question,shows:[semantic-slug],actions?:[slug]}].',
    'Reuse field/relationship slugs across different renderings.',
    'Add workspace:<shared slug> only to high-frequency workbench views.',
    'intent.nav=required needs a workspace.',
    'Choose the relevant pages from confirmed tasks.',
    'Plan transitions:[{id:globally unique slug,kind:"object"|"view"|"local",to?:otherPageId,trigger,pattern:slug,region:regionId,preserve:[otherRegionIds],interrupt,reduced}].',
    'Include a representative change per page, an object switch per workspace and a cross-page view change for multi-page workspaces.',
    'Use kind:object only for a record switch in a declared workspace. Use kind:local for in-page changes such as expanding an item. Only kind:view can specify to.',
    'For genuinely separate one-off screens like sign-in sharing a workbench flow, explain outsideWorkspace in a sentence.',
    'Never exempt workbench detail routes.',
    'Keep the same changing region ID and all preserved IDs on the destination.',
    'Explicit static preferences and justified instant local actions use pattern:"none" with reason.',
    'Only noninteractive pages with primaryAction:null may use [{pattern:"none",reason}].',
  ].join(' '),
  prototype: [
    'For workbenches show populated A and B, secondary disclosures, and real hover/keyboard states.',
    'Plan the same shell and data across related views.',
    'In workbenches let React pages accept a shared persistent parent via props.',
    'Render a preview of the sidebar only in standalone mode and leave a content slot in production.',
    'In the prototype, preview a genuine useful secondary state, including expanded details.',
    'Mark each real block data-af-region="<id>" in the prototype and shipped UI.',
    'Keep the changing region mounted across input or replace it in-place under the same ID.',
    'For animated changes animate that region (or a child marked data-af-motion="<transition-id>") using CSS transitions, keyframes or Web Animations.',
    'Keep non-moving siblings mounted.',
    'In workspaces put matching data-af-object on the changing region and each clickable object link, with aria-current on the selection.',
    'Set data-af-sidebar="<workspace>" and data-af-nav="expanded|collapsed|peek|open|closed" on the sidebar, and data-af-sidebar-toggle="<workspace>" on its toggle.',
    'Remove redundant summaries, list copies of graphs, raw field dumps and needless back-only detours.',
    'Keep accessible equivalents.',
  ].join(' '),
  contracts: [
    'For actions that allow edits while waiting, cover an unrelated edit during the request and a change that supersedes it. Check the final state against the approved behavior.',
    'Link a Web UI task case (separate from brand-logo-web and web-i18n-*) to each affected product page and exercise its transitions.',
    'Freeze outcomes, not markup counts or duplicated lists.',
    'The worker derives acceptance.json interactions and owns motion-audit.mjs.',
  ].join(' '),
  navigation: [
    'Workbenches keep a persistent left sidebar in a shared route layout on desktop, including detail, loading and error.',
    'Persist explicit collapse across reload.',
    'After a short hover delay (about 150 ms), peek as an overlay without moving content. Allow entering it, Escape, focus and keyboard pinning.',
    'Close peek when both pointer and focus leave.',
    'Keep explicit pinning separate.',
    'Use an accessible top-left drawer with focus return on narrow touch screens.',
    'Preserve selection, filters, scroll, object-local drafts and deep links.',
    'Never show stale data for another object.',
    'Keep polling quiet.',
  ].join(' '),
  motion: [
    'Tie pending work to the inputs that determine its result. Preserve independent edits and ignore responses for superseded inputs.',
    'For user navigation immediately acknowledge selection and transition only the changed region.',
    'Keep context stable, support reversal and rapid input, respect reduced motion.',
    'When restoring focus after dismissal, respect any newer focus choice. Test both an idle dismissal and an immediate move to another control before the next frame.',
    'Visual continuity and feedback matter, never animation counts or a particular library.',
    'For object and view changes start with a local 140–200 ms fade or small translation.',
    'Let the user reverse immediately.',
    'Polling must never replay entrances.',
    'Avoid relying on color alone.',
    'Test identity, loading, stale responses, keyboard focus, interrupted results and deep links.',
  ].join(' '),
  evidence: [
    'Wait for the page state you measure. Finish session setup once, observe loaded records before counting, and wait for the responsive layout before using its controls.',
    'Only if frozen acceptance.json has interactions, exercise them as follows.',
    'In the last web-e2e covering the case and all of its flows import {recordInteraction,recordNavigation} from the frozen .appfoundry/motion-audit.mjs.',
    'Wait for the intended control inside the changing region before starting the probe. A persistent header can be ready while the page is still loading.',
    'Call await recordInteraction(page,id,exercise,returnToA) where exercise performs a real click or keypress and waits for the correct visible outcome once in each no-preference and reduce mode on the production app.',
    'Run workspace interactions on desktop >=1024px.',
    'Object switches click the matching sidebar link directly and require returnToA (async callback switching back via the sidebar).',
    'The helper also repeats both clicks rapidly.',
    'Keep both objects selectable and await the expected state in each callback.',
    'Keep the document and preserved regions mounted during the tested change.',
    'Mark each substantive region data-af-region="<region>" in shipping UI, including changing content and preserved siblings.',
    'When animating, animate the region itself or mark its changing child data-af-motion="<id>".',
    'Put data-af-sidebar="<workspace>" and data-af-nav="expanded|collapsed|peek|open|closed" on the actual sidebar or drawer panel, and data-af-sidebar-toggle="<workspace>" on its visible toggle. For selected records put matching data-af-object on the changing region and current sidebar link (aria-current).',
    'In the first object switch case per workspace also call await recordNavigation(page,workspace) twice, on a fresh desktop >=1024px and narrow <=480px hasTouch page.',
    'Start with expanded desktop and closed mobile.',
    'Probe clicks, hovers, reloads and sends Escape.',
    'Assert rapid input, focus, A/B isolation and preserved context independently.',
    'If a sample is absent, replay in a clean context before diagnosing.',
    'Use synthetic records only. The worker can capture a frame of an in-progress interaction. Keep credentials and private content out of the viewport.',
    'Never inject markers or synthesize evidence in tests.',
  ].join(' '),
  review: [
    'Review any regionReview candidate pairs in context in prototype diagnostics and production observations.',
    'Require a concrete duplicated answer AND no distinct action or accessibility/diagnostic purpose before requesting a merge.',
    'Cite both regions and what to remove.',
    'Similar words or shared fields alone are not defects.',
    'Check each planned change against the recorded time series, actual visible targets, input, interruption, focus and final state.',
    'Reject test-injected markers or unrelated spinner evidence.',
    'Timing preferences are suggestions.',
  ].join(' '),
};
