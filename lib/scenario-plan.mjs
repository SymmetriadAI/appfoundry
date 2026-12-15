import { kitMutations, httpAdapters } from './module-packages.mjs';
import { usesWebTasks } from './catalog.mjs';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { inspectRequirements } from './requirements.mjs';
import { recordAction } from './web-records.mjs';
import { compileHandoffs } from './web-handoffs.mjs';
import { contentDigest, factsSchema } from './assurance.mjs';
import { assert, paths, replaceWorkerOutput } from './stage-files.mjs';
import { moduleScenarios } from './kits/v1/scenarios.mjs';
import { verifyTableJourneys } from './decision-journeys.mjs';
import { factRefs, ruleIndex, rulesForWebPath } from './rule-coverage.mjs';
import { flowLabels, flowMarkets, flowSteps } from './user-flows.mjs';

export { usesScenarios } from './scenario-schema.mjs';
const needsApproval = run => run.protocolVersion >= 16 &&
  run.modulePlan?.modules.some(m => m.profiles?.includes('follow-approval'));
const webRunner = run => run.protocolVersion >= 24 && run.platforms.includes('web');
export const scenarioCode = run => [paths.scenarioRunner, ...(needsApproval(run) ? [paths.followApproval] : []),
  ...(webRunner(run) ? [paths.webJourneyRunner] : []),
  ...(webRunner(run) && run.protocolVersion >= 28 ? [paths.webObservations, paths.webMutationRunner] : []),
  ...(webRunner(run) && run.protocolVersion >= 32 ? [paths.webRecordRunner] : []),
  ...(run.protocolVersion >= 17 ? [paths.mutationRunner] : [])];
export const scenarioFiles = run => [paths.scenarioPlan, ...scenarioCode(run)];
export const adapterFile = layer => 'tests/appfoundry/' + layer + '.mjs';
const platformLayer = { web: 'web-e2e', mobile: 'native-e2e' };

export function adapterGuide(run) {
  const guide = scenarioAdapterGuide + (webRunner(run) && run.protocolVersion >= 28 ? webMutationGuide : '') + (webRunner(run) ?
    ' For rows in a scoped list, use rowWithText(rows, label) from .appfoundry/web-journey-runner.mjs when exported. Its exact text filter is relative to each row. Keep the region on rows only. Verify a unique visible row and read its value separately. Establish the populated list before checking a removal.' +
    ' For approved Web failure and concurrency checks in your tests, use withWebRequest from .appfoundry/web-journey-runner.mjs when exported. Call await withWebRequest(page, {method, path, failure:{status,json}}, trigger) or supply whilePending instead of failure to exercise an edit before releasing a real request. Verify the visible result and persisted state. Keep normal paths live. Never unroute a pending request before handling it.' : '') +
    (run.protocolVersion >= 23 && run.modulePlan?.modules.length ?
    ' For modules in scenarios.json httpAdapters, backend.mjs must also export openModule(context). Return {control,request,snapshot,close}. Prepare isolated real state, two fresh same-method loopback Request objects (valid control on independent data and the target operation), async snapshot() with named persisted nonnegative integer counters or the reference file SHA-256, and async close(). The worker fetches the control, takes a snapshot, fetches the target and measures the delta. Include authority for account boundaries. No canned results.' : '') + (run.protocolVersion >= 17 ? applicationMutationGuide +
    ' For flow:<id> labels consult optional flowSteps[id] in scenarios.json for [role,action,intent]. Bind each role to an independent real session or appropriate service. Approved inputs and expected observations take precedence. Never run a second test just for a label.' : '');
  if (!needsApproval(run)) return guide;
  return guide + ' Exception for plan version 2 follow-approval profile inputs on Web and backend: the frozen .appfoundry/follow-approval.mjs owns all actions and assertions. Read it. Implement tests/appfoundry/follow-approval.mjs exporting async openDriver(context), optional shutdown(). Provide an isolated driver with absentId, request(forward|reverse), withdraw(), block(persona), approve(persona,id) returning accept|deny|reject, read(), openQueue() for Web and close(). Read normalized {forward,reverse,blocks,notices,readable,untouched} from live application storage and access checks. forward and reverse are active [{id,state}], blocks are blocking personas, notices are visible approval request IDs for the requester, untouched contains all other records which must remain unchanged. openQueue returns the approval button Locator, feedback Locators {accept,reject,retry} including every conflicting message, and observe() subscribing before the click to return actual {outcome,requestId,pendingIds} after refresh. No click in observe. Preserve ordinary layer adapters for all non-profile scenarios and native. No expected values in the driver.';
}

// A denied actor may not be able to prepare the required state. Reach it
// with the primary actor, then attempt the final event with the named actor.
function shortestPaths(machine, actor, rule) {
  const paths = new Map([[machine.initial, []]]);
  const edges = new Map(machine.states.map(state => [state, []]));
  for (const edge of machine.transitions) if (edge.to) edges.get(edge.from).push(edge);
  for (const [from, prefix] of paths) {
    for (const { event, to, effects } of edges.get(from)) {
      if (paths.has(to)) continue;
      const expect = { from, to, outcome: 'accept', effects: effects ?? {} };
      if (to === rule.success && rule.facts) expect.facts = rule.facts;
      paths.set(to, [...prefix, { input: { actor, event }, expect }]);
    }
  }
  assert(paths.size === machine.states.length, '无法构造可执行的状态路径');
  return Object.fromEntries(paths);
}

const webMutationGuide = ' For reloadable Web journeys with independently measured business outcomes, challenge representative checks with optional checks.json webMutations entries {scenarioId,step,script,expression,operator,before?,after?,absent?}. Pin a 1-based assert step or the exact absent key of an observe step. Select a unique expression in a same-origin loopback production .js or .mjs asset, with exact neighboring fragments if needed. Use a pathname such as /assets/pricing-*.js. Operators are increment, negate or alter-text. The frozen worker compares isolated clean and changed runs. Only a changed value caught by that exact outcome passes. Do not change application code to accommodate mutation testing.';
const applicationMutationGuide = ` For each frozen mutationTargets item add one checks.json applicationMutations entry {scenarioId,fact,file,expression,operator} in plan order. Select a listed fact. Point to a unique pure predicate or numeric expression in a production JS/TS module actually imported in this Node process by the adapter or in-process server. Operators negate and zero are fixed. Mutation runs during the final event only, or supply action equal to one unique given step that changes durable state. Measure the resulting business fact even on incorrect behavior. Do not assert the expected delta inside the adapter. For a non-Node or out-of-process boundary only, document {scenarioId,unsupported:"specific technical reason"} for independent review, never as a pass. Never special-case mutation in test or application code.`;

// One extra execution per audience. Prefer the server layer and a nontrivial
// current generation with an existing reciprocal relationship for approvals.
function mutationTargets(industry, scenarios) {
  const targets = [];
  for (const market of ['tob', 'toc']) {
    const candidates = industry.filter(c => c.market === market && c.status === 'linked');
    for (const layer of ['backend', 'web-e2e', 'native-e2e']) {
      for (const item of candidates) {
        const selected = scenarios.filter(s => s.layer === layer && s.rules?.includes('industry:' + item.id));
        const s = selected.find(s => s.input.generation === 2 && s.input.persona === 'author' &&
          s.input.given.includes('reverse-approved')) ?? selected[0];
        if (!s) continue;
        const refs = factRefs({ ...s.input, facts: s.expect.facts });
        const facts = item.refs.filter(ref => refs.includes(ref)).map(ref => ref.split(':').at(-1));
        targets.push({ market, rule: item.id, scenarioId: s.id, facts });
        break;
      }
      if (targets.at(-1)?.market === market) break;
    }
  }
  return targets;
}

// Rebuild from approved source, independent of the materialized report.
// A dropped record path must be detectable even if its summary vanished too.
function verifyRecordJourneys(brief, run, requirements) {
  const hasRecords = path => path.records || path.steps.some(step => recordAction(step.action) || step.restoredFrom);
  if (!brief.flows.some(f => f.features?.some(r => r.page?.journeys?.some(hasRecords))) &&
      !requirements.webJourneys?.some(hasRecords) &&
      !requirements.webCoverage?.journeys?.some(j => j.collections || j.recordActions || j.reloads)) return;
  const fresh = inspectRequirements(brief, run);
  for (const key of ['webJourneys', 'webCoverage', 'webOutcomes']) {
    assert(isDeepStrictEqual(requirements[key], fresh[key]), 'Changed record or persistence plan in ' + key);
  }
}

export function compileScenarios(run, brief, requirements, acceptance, bindings = []) {
  if (run.protocolVersion >= 32 && run.platforms.includes('web')) verifyRecordJourneys(brief, run, requirements);
  if (run.protocolVersion >= 30) verifyTableJourneys(brief, run, requirements);
  const markets = run.protocolVersion >= 17 ? flowMarkets(brief, run) : undefined;
  const rows = new Map(requirements.rows.map(row => [row.id, row]));
  const features = new Map(brief.flows.flatMap(f => (f.features ?? []).map(v => [v.id, v])));
  const scenarios = [], prefixes = {}, ids = new Set();
  const affected = flowIds => run.mode !== 'incremental' || flowIds.some(id => brief.changedFlowIds.includes(id));
  const add = (entry, layer, input, expect, featureId, rules, view) => {
    const ref = { layer, caseId: entry.id, ...(featureId && { featureId }), input };
    const id = 'sc-' + contentDigest(ref).slice(0, 24);
    assert(!ids.has(id), '重复的可执行场景 ' + entry.id + ' ' + id);
    ids.add(id);
    scenarios.push({ id, ...ref, flowIds: entry.flowIds, expect, ...(rules?.length && { rules }), ...(view && { view }) });
  };
  const cases = new Map();
  for (const entry of acceptance.cases) {
    if (!run.platforms.includes(entry.platform)) continue;
    cases.set(entry.id, entry);
    if (!affected(entry.flowIds)) continue;
    if (entry.appfoundryModule) {
      const mod = run.modulePlan?.modules.find(m => m.id === entry.appfoundryModule && m.cases.some(c => c.id === entry.id));
      assert(mod && entry.kind === 'security', '非工作器生成的模块用例 ' + entry.id);
      for (const { input, expect } of moduleScenarios(mod.id, entry.market, run.modulePlan.market)) {
        add(entry, 'backend', input, expect);
      }
      continue;
    }
    const service = entry.kind === 'functional' && entry.featureIds?.length &&
      entry.featureIds.every(id => !rows.get(id)?.page);
    const layer = service || (entry.kind === 'security' && entry.layer === 'backend') ?
      'backend' : platformLayer[entry.platform];
    const { facts } = entry;
    assert(factsSchema.safeParse(facts).success,
      entry.id + ' 需要非空的 facts 对象，写明独立可观测结果，如 {"count":1,"visible":true}');
    add(entry, layer, { event: 'case' }, { outcome: 'accept', effects: {}, facts });
  }
  for (const path of requirements.webJourneys ?? []) {
    if (!affected(path.flowIds)) continue;
    const owner = rows.get(path.owner);
    const entry = cases.get([...owner.caseIds].sort()[0]);
    assert(entry, path.id + ' missing functional acceptance case');
    add({ id: entry.id, flowIds: path.flowIds }, 'web-e2e',
      { event: 'web-journey', journey: path }, { outcome: 'accept', effects: {} }, owner.id, rulesForWebPath(owner, path));
  }
  const handoffs = compileHandoffs(brief, run, requirements.rows, requirements.webJourneys);
  assert(isDeepStrictEqual(handoffs, requirements.webHandoffs ?? []), 'Web handoff plan changed before freeze.');
  for (const handoff of handoffs) {
    const owner = rows.get(handoff.legs[0].feature);
    const entry = cases.get([...owner.caseIds].sort()[0]);
    assert(entry && affected(handoff.flowIds), handoff.id + ' missing active handoff case.');
    for (const width of [1440, 390]) {
      add({ id: entry.id, flowIds: handoff.flowIds }, 'web-e2e',
        { event: 'web-handoff', handoff, width }, { outcome: 'accept', effects: {} }, owner.id);
    }
  }
  for (const row of rows.values()) {
    if (!affected([row.flowId])) continue;
    assert(row.scenarios?.length, row.id + ' 缺少可执行规则');
    const feature = features.get(row.id);
    if (feature.machine) prefixes[row.id] = shortestPaths(feature.machine, row.actor, row.rule);
    const entry = cases.get([...row.caseIds].sort()[0]);
    assert(entry, row.id + ' 缺少验收用例');
    const layer = row.page ? platformLayer[row.platform] : 'backend';
    const forScenario = ruleIndex(row);
    const industry = (requirements.industry ?? []).filter(item => item.status === 'linked' && item.feature === row.id);
    for (const scenario of row.scenarios) {
      const { layer: target = layer, effects = {}, outcome, facts, to, ...input } = scenario;
      input.event ??= 'invoke';
      const expect = { outcome, effects, ...(facts && { facts }), ...(input.from && { from: input.from, to }) };
      const rules = forScenario(scenario);
      if (markets) rules.push(...flowLabels(industry, row, scenario, markets.get(row.actor)));
      for (const item of industry) {
        if (item.refs.some(ref => factRefs(scenario).includes(ref))) rules.push('industry:' + item.id);
      }
      // A visible but unrelated locator cannot substantiate explicit feedback
      // or a business state that the approved lifecycle maps to the UI.
      const feedback = typeof facts?.feedback === 'string' ? facts.feedback : undefined;
      const state = to && row.rule?.observable?.[to];
      const view = usesWebTasks(run) && target === 'web-e2e' && row.page && (feedback || state)
        ? { feature: row.id, ...(feedback && { feedback }), ...(state && { page: row.page.id, state }) } : undefined;
      add({ id: entry.id, flowIds: [row.flowId] }, target, input, expect, row.id, rules, view);
    }
  }
  const plan = { version: run.protocolVersion >= 16 ? 2 : 1, runId: run.id, prefixes, scenarios };
  if (run.protocolVersion >= 17) {
    const steps = flowSteps(scenarios.flatMap(s => s.rules ?? []));
    if (Object.keys(steps).length) plan.flowSteps = steps;
    const targets = mutationTargets(requirements.industry ?? [], scenarios);
    if (targets.length) plan.mutationTargets = targets;
  }
  const adapters = httpAdapters(run, bindings);
  if (Object.keys(adapters).length) plan.httpAdapters = adapters;
  const mutations = kitMutations(run, bindings);
  if (Object.keys(mutations).length) plan.kitMutations = mutations;
  assert(scenarios.length > 0, '本次变更没有可执行验收场景');
  assert(scenarios.length <= 12000 && Buffer.byteLength(JSON.stringify(plan)) <= 3_000_000,
    '可执行场景超过 12000 条或 3 MB，请拆分本次变更');
  return plan;
}

export async function sealScenarios(cwd, run, brief, plan) {
  const inventory = compileScenarios(run, brief, plan.requirements, plan.acceptance, plan.architecture?.moduleBindings);
  await replaceWorkerOutput(cwd, paths.scenarioPlan, JSON.stringify(inventory) + '\n');
  await replaceWorkerOutput(cwd, paths.scenarioRunner, await readFile(new URL('./scenario-runner.mjs', import.meta.url)));
  if (webRunner(run)) await replaceWorkerOutput(cwd, paths.webJourneyRunner,
    await readFile(new URL('./web-journey-runner.mjs', import.meta.url)));
  if (webRunner(run) && run.protocolVersion >= 28) {
    await replaceWorkerOutput(cwd, paths.webObservations, await readFile(new URL('./web-observations.mjs', import.meta.url)));
    await replaceWorkerOutput(cwd, paths.webMutationRunner, await readFile(new URL('./web-mutation.mjs', import.meta.url)));
  }
  if (webRunner(run) && run.protocolVersion >= 32) await replaceWorkerOutput(cwd, paths.webRecordRunner,
    await readFile(new URL('./web-record-runner.mjs', import.meta.url)));
  if (run.protocolVersion >= 17) await replaceWorkerOutput(cwd, paths.mutationRunner,
    await readFile(new URL('./application-mutation.mjs', import.meta.url)));
  if (run.protocolVersion >= 16 && inventory.scenarios.some(s => s.input.profile)) {
    assert(needsApproval(run), 'Missing approved social module for follow-approval');
  }
  if (needsApproval(run)) await replaceWorkerOutput(cwd, paths.followApproval,
    await readFile(new URL('./kits/v1/follow-approval.mjs', import.meta.url)));
}

export const scenarioModelGuide = `Model every distinct business history separately. For each assurance rule and each exception add facts, a nonempty object of measured postconditions such as {"pending":0,"can-read":false,"notices":1}. Keys and string values are lowercase slugs. Other values are booleans or integers. Include exception effects if any. Use optional rule.journeys:[{id,actor,given:["request","open-queue","withdraw"],event:"approve",outcome:"reject",effects:{},facts:{"pending":0,"can-read":false}}] for histories not distinguished by the decision table. actor is an existing audience. given is an ordered list of setup actions including identity/tenant, stale page and interleaving when relevant. Separate withdrawal from reapplication, replay from a fresh attempt, roles and ownership. Include each relevant variant in the approved spec. Never infer new product behavior from an example.`;
export const scenarioCaseGuide = 'Every current acceptance case needs facts, a nonempty JSON object of up to 32 independently measurable results. Use lowercase slug keys and boolean, integer or slug values. Example {"saved-count":1,"owner-visible":true}. Security cases tested on the server may declare layer:"backend". Split independent outcomes. Do not author the worker-owned scenarios.json or scenario-runner.mjs.';
export const scenarioAdapterGuide = `Read the frozen .appfoundry/scenarios.json and scenario-runner.mjs. In addition to normal registered tests implement tests/appfoundry/<layer>.mjs for each listed layer (web-e2e, native-e2e, backend). These are worker-invoked Node ES modules. Export async open({id,caseId,featureId,layer,input}) returning an isolated real app session with async step(input), async given(action) for each ordered journey setup action (assert it happened and return true), and async close(). Optional module export shutdown() releases shared resources. The worker first replays prefixes[featureId][input.from] in order via step, then calls step(input). Derive each result from actual observations. Return exactly {outcome,effects,from?,to?,facts?} matching the plan's expect shape. Measure persisted changes and rejection/no writes independently. For event case execute and assert the complete acceptance case, reporting its measured facts, with effects:{} since feature steps check resource deltas. For web-e2e also return locator, a live visible Playwright Locator for the actual result on every step, including rejection or unchanged UI. Native steps return deviceProof:{platform:"ios"|"android",visible:true} from actual device assertions. Blocked actions can be checked by observing disabled/absent controls with a visible context and unchanged data. No canned observations, copying expectations, skip logic, or substitutes for the shipping app. Preserve the registered E2E scripts. Add test-results/appfoundry/ to .gitignore.`;
