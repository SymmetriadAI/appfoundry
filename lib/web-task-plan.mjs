import { readFile } from 'node:fs/promises';
import { contentDigest } from './assurance.mjs';
import { audienceGuidance, designMarkets } from './audience-design.mjs';
import { designSurfaces } from './design-intent.mjs';
import { inspectRequirements, serviceFlow } from './requirements.mjs';
import { readWebBaseline, trialRecipe } from './web-baseline.mjs';
import { trialTargets } from './web-trials.mjs';
import { assert, paths, readJSON, replaceWorkerOutput, within } from './stage-files.mjs';

const unique = items => [...new Set(items)];
const active = decision => decision && !['excluded', 'na', 'open'].includes(decision.source);

export const taskRubrics = {
  narrative: 'Judge the promise, credible supporting evidence, reading rhythm, responsive art direction and reachability of the next action.',
  explore: 'Compare items, find a particular result and return. Check differentiating details, selection, position, content extremes and empty results.',
  operate: 'Check object identity, scan and edit cost, input, confirmation, interruption, denial, error recovery and visible durable outcomes.',
};

function roles(flow, rows, pages, product) {
  const text = [flow.trigger, ...flow.steps, flow.success].join('\n');
  const views = pages ? pages.map(page => page.surface) : designSurfaces([product, text].filter(Boolean).join('\n'));
  const result = [];
  if (views.includes('landing')) result.push('narrative');
  if (rows.some(row => row.kind === 'search') ||
      /浏览|检索|搜索|探索|筛选|比对|挑选|\b(?:browse|search|filter|explore|compare)\b/i.test(flow.steps.join('\n'))) {
    result.push('explore');
  }
  if (rows.some(row => !['view', 'search', 'access'].includes(row.kind)) ||
      /填写|输入|提交|保存|编辑|批准|预约|打卡|定制|下单|\b(?:submit|save|edit|approve|reserve|customize|check in|order)\b/i.test(text)) {
    result.push('operate');
  }
  if (!result.length || (views.includes('product') && result.length === 1 && result[0] === 'narrative')) {
    result.push(rows.length && rows.every(row => row.kind === 'view') ? 'explore' : 'operate');
  }
  return result;
}

function contract(row, flow, brief) {
  const { id, title, kind, expected, actor, page, operationId, rule, decisions } = row;
  const original = flow.features.find(feature => feature.id === id);
  const risks = [];
  if (page) {
    for (const [key, decision] of Object.entries(decisions)) {
      if (!active(decision) || !['denial', 'conflict', 'validation', 'failure', 'empty', 'recovery'].includes(key)) continue;
      risks.push({ key, expected: decision.value, source: decision.source });
    }
    for (const edge of rule?.exceptions ?? []) {
      const feedback = edge.facts?.feedback;
      if (feedback && typeof feedback === 'string') {
        risks.push({ key: 'edge-' + edge.edge, expected: edge.expected, feedback, source: 'rule' });
      }
    }
  }
  const sources = (brief.assurance?.links ?? []).filter(link =>
    link.targets?.some(key => key === id || key.startsWith(id + '.'))).map(link => link.source);
  return { id, title, kind, expected, actor, operationId, decisions, sources, risks,
    ...(page && { pageId: page.id, route: page.route, states: page.states }),
    ...(original.machine && { machine: original.machine }),
    ...(rule && { entity: rule.entity, access: rule.access, effects: rule.effects,
      exceptions: rule.exceptions, observable: rule.observable, facts: rule.facts, histories: rule.journeys }) };
}

// One author owns a shared page and any continuous draft traversing it.
// Resource sharing alone creates review dependencies, never permission grants.
function groupAuthors(tasks, journeys, transfers) {
  const parent = new Map(tasks.map(task => [task.id, task.id]));
  function find(id) {
    assert(parent.has(id), 'Unknown Web task ' + id);
    while (id !== parent.get(id)) id = parent.get(id);
    return id;
  }
  function join(ids) {
    if (!ids.length) return;
    const roots = unique(ids.map(find)).sort();
    for (const root of roots) parent.set(root, roots[0]);
  }
  const owner = new Map();
  for (const task of tasks) {
    for (const page of task.pageIds) {
      if (owner.has(page)) join([owner.get(page), task.id]);
      else owner.set(page, task.id);
    }
  }
  for (const journey of journeys) join(journey.flowIds);
  for (const transfer of transfers) join([transfer.from, transfer.to]);
  const groups = new Map();
  for (const task of tasks) {
    const id = find(task.id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(task);
  }
  return [...groups].map(([id, group]) => ({
    id, taskIds: group.map(task => task.id), pageIds: unique(group.flatMap(task => task.pageIds)),
    roles: unique(group.flatMap(task => task.roles)), journeyIds: unique(group.flatMap(task => task.journeyIds)),
  }));
}

export function compileWebTasks(run, brief, product, catalog, baseline) {
  const report = brief.version === 2 ? inspectRequirements(brief, run) : {};
  assert(!report.questions?.length, 'Resolve business decisions before Web design.');
  const rows = report.rows?.filter(row => row.platform === 'web') ?? [];
  const flows = brief.flows.filter(flow => flow.platform === 'web');
  const journeys = report.webJourneys ?? [];
  const byId = new Map(rows.map(row => [row.id, row]));
  const retained = id => baseline && !brief.changedFlowIds.includes(id);
  const contracts = rows.map(row => {
    const flow = flows.find(item => item.id === row.flowId);
    const current = contract(row, flow, brief);
    if (!retained(row.flowId)) return current;
    const prior = baseline.plan.contracts.find(c => c.id === row.id);
    assert(prior && prior.actor === row.actor && prior.pageId === row.page?.id && prior.route === row.page?.route &&
      prior.kind === row.kind && (serviceFlow(flow) ||
      baseline.plan.tasks.some(task => task.id === row.flowId && task.featureIds.includes(row.id))),
    'Mismatched retained feature ' + row.id);
    // Source numbers belong to that earlier brief alone. Keep the original
    // authorization for its regression without rebinding it to this delta.
    return { ...prior, sources: [], fromRun: prior.fromRun ?? baseline.plan.runId };
  });
  const byFeature = new Map(contracts.map(c => [c.id, c]));
  const visible = flows.filter(flow => !serviceFlow(flow));
  const tasks = visible.map(flow => {
    const features = rows.filter(row => row.flowId === flow.id);
    const pages = catalog?.pages.filter(page => page.platform === 'web' && page.flowIds.includes(flow.id));
    const pageIds = unique(pages?.map(p => p.id) ?? features.flatMap(row => row.page ? [row.page.id] : []));
    assert(!catalog || pageIds.length, 'Missing pages for Web task ' + flow.id);
    const entries = features.map(row => row.id);
    const taskJourneys = journeys.filter(path => path.flowIds.includes(flow.id));
    const saved = retained(flow.id) && baseline.trials.find(t => t.id === flow.id);
    if (saved) assert(saved.actor === flow.audienceId, 'A retained task cannot switch actors.');
    return { id: flow.id, actor: flow.audienceId, entry: flow.trigger, goal: flow.success, steps: flow.steps,
      ...(retained(flow.id) && { regression: saved ? contentDigest(trialRecipe(saved)) : null }),
      exceptions: flow.edgeCases, roles: roles(flow, features, pages, visible.length === 1 ? product : undefined),
      pageIds, featureIds: entries,
      journeyIds: taskJourneys.map(path => path.id),
      resources: unique(entries.map(id => byFeature.get(id)).flatMap(c => c.entity ? [c.entity, ...Object.keys(c.effects)] : [])) };
  });
  const transfers = (report.entryCases ?? []).filter(entry => entry.transfer && byId.has(entry.feature)).map(entry => ({
    from: byId.get(entry.feature).flowId, to: byId.get(entry.transfer.feature).flowId,
    source: entry.feature, destination: entry.transfer.feature, state: entry.transfer.state,
    fields: entry.transfer.carry.map(field => field.key),
  }));
  const groups = groupAuthors(tasks, journeys, transfers);
  if (run.protocolVersion >= 34) {
    const markets = designMarkets(brief, run);
    // Choose once, before screen planning. Adding a primary action later
    // may require another playback, never a second design competition.
    const interactive = new Set(trialTargets({ tasks, contracts, transfers }, { pages: [] }).map(t => t.id));
    for (const task of tasks) {
      const flow = visible.find(item => item.id === task.id);
      const earlyRoles = roles(flow, rows.filter(row => row.flowId === task.id), undefined,
        visible.length === 1 ? product : undefined);
      task.market = markets.get(task.actor) ?? 'auto';
      task.exploration = run.mode === 'incremental' ? 'preserve' :
        task.market === 'toc' || earlyRoles.includes('narrative') || !interactive.has(task.id) ? 'visual' : 'interaction';
    }
  }
  if (catalog) {
    const assigned = new Set(groups.flatMap(group => group.pageIds));
    for (const page of catalog.pages.filter(page => page.platform === 'web')) {
      assert(assigned.has(page.id), 'A Web page needs a user task owner: ' + page.id);
    }
  }
  const resources = unique(contracts.flatMap(row => row.entity ? [row.entity, ...Object.keys(row.effects)] : []))
    .map(id => ({ id, consumers: tasks.filter(task => task.resources.includes(id)).map(task => task.id),
      writers: contracts.filter(row => ['write', 'remove'].includes(row.effects?.[id])).map(row => row.id) }));
  const inputs = contentDigest({ brief, product, revision: run.specification?.revision,
    ...(run.protocolVersion >= 34 && { design: tasks.map(({ id, market, exploration }) => ({ id, market, exploration })),
      preferences: audienceGuidance(tasks) }),
    ...(baseline && { previous: baseline.plan.inputs }), ...(catalog && {
    pages: catalog.pages.filter(p => p.platform === 'web').map(({ id, route, flowIds, states, surface }) =>
      ({ id, route, flowIds, states, surface })),
  }) });
  return { version: 1, runId: run.id, inputs, tasks, contracts, resources, journeys, transfers, groups,
    ...(report.webHandoffs && { handoffs: report.webHandoffs }) };
}

export async function webTaskPlan(cwd, run, { write = false, catalog } = {}) {
  const path = catalog ? paths.webCompositions : paths.webBehavior;
  const brief = await readJSON(cwd, paths.brief);
  const product = await readFile(await within(cwd, paths.product), 'utf8');
  const baseline = run.webBaseline ?? (run.webTasks?.continuation && await readWebBaseline(cwd, run.baseCommit));
  const plan = compileWebTasks(run, brief, product, catalog, baseline);
  if (write) await replaceWorkerOutput(cwd, path, JSON.stringify(plan, null, 2) + '\n');
  else assert(contentDigest(await readJSON(cwd, path)) === contentDigest(plan), 'Stale Web task plan: ' + path);
  return plan;
}

export function publicTask({ id, actor, roles, pageIds, journeyIds, goal, market, exploration }) {
  return { id, actor, roles, pageIds, goal, journeyIds, ...(market && { market, exploration }) };
}

export function describeWebTasks(plan, path) {
  return { path, inputs: plan.inputs, tasks: plan.tasks.map(publicTask), owners: plan.groups, transfers: plan.transfers,
    ...audienceGuidance(plan.tasks),
    ...(plan.handoffs && { handoffs: plan.handoffs }), rubrics: taskRubrics,
    instructions: 'Use the worker-owned behavior contract at path. Preserve actors, keyed transfers, business outcomes, exceptions and access boundaries across all consumers. Plan each whole user task. Give every shared view one composition owner. Use task roles as review criteria independent of audience. Keep distinct empty, filtered, denied and failed results when applicable. For scenario.view return the live result locator inside data-af-feature. For view.state use the matching data-af-state on that feature and data-af-page ancestor. For view.feedback mark the visible, nonempty result text itself data-af-feedback with the exact approved feedback slug. Never mark a container unrelated to the result. The signed brief controls conflicts.' };
}

// Both the initial behavior author and the competing author see the same
// assignment. A handoff carries an identity, never another actor's setup.
export function compositionBrief(plan, group) {
  const tasks = plan.tasks.filter(task => group.taskIds.includes(task.id));
  const features = new Set(tasks.flatMap(task => task.featureIds));
  const paths = new Set(group.journeyIds);
  const handoffs = (plan.handoffs ?? []).flatMap(({ id, entity, legs }) => {
    const local = legs.flatMap((leg, index) => paths.has(leg.journey) ? [{ ...leg, position: index + 1 }] : []);
    return local.length ? [{ id, entity, legs: local }] : [];
  });
  return { owner: group.id, tasks, contracts: plan.contracts.filter(c => features.has(c.id)),
    journeys: plan.journeys.filter(j => paths.has(j.id) && !j.inactive), handoffs,
    transfers: plan.transfers.filter(t => group.taskIds.includes(t.from)),
    ...audienceGuidance(tasks), criteria: group.roles.map(role => taskRubrics[role]) };
}
