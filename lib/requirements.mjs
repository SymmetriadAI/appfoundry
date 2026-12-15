import { z } from 'zod';
import { moduleDecisions, moduleIds } from './product-modules.mjs';
import { priceCombinations } from './price-combinations.mjs';
import { inspectTables } from './decision-tables.mjs';
import { decisionId, deriveScenarios, effectsSchema } from './assurance.mjs';
import { assert, isSlug } from './stage-files.mjs';
import { entryCases, entrySchema, inspectScope, reviewCases } from './domain-scope.mjs';
import { ruleSummary } from './rule-coverage.mjs';
import { slug as id, featureDecisions as rules } from './scenario-schema.mjs';
import { inspectIndustry } from './industry-rules.mjs';
import { compileJourneys, journeysSchema } from './web-journeys.mjs';
import { compileHandoffs } from './web-handoffs.mjs';
import { interactionSchema } from './web-transitions.mjs';

const text = z.string().min(1).max(1200).regex(/\S/);
const list = z.array(id).min(1).max(64);
const references = z.array(z.number().int().positive()).min(1);
const machine = z.strictObject({
  states: list, events: list, initial: id, terminal: list,
  transitions: z.array(z.strictObject({ from: id, event: id, to: id.nullable(), effects: effectsSchema.optional() })).min(1).max(4096),
  forbidden: z.array(z.strictObject({ from: id, to: id })).max(128).optional(),
});

const explicitDecisions = new Set(['permission', 'confirmation', 'retention', 'recovery', 'conflict', 'visibility', 'denial']);
const unresolved = /^(?:待定|待澄清|待确认|未确定|未知|tbd|todo|unknown|pending|\?+)$/i;
export const removedFeatureSchema = z.strictObject({ id, reason: text });
const prompts = {
  empty: '没有数据或未匹配时显示什么？', failure: '失败时如何反馈和恢复？',
  validation: '哪些输入有效，如何处理无效输入？', duplicates: '重复操作或重复提交如何处理？',
  permission: '谁可以执行该操作？', confirmation: '执行前需要怎样的确认？',
  retention: '已有数据和关联记录如何保留或清理？', recovery: '操作后是否可以恢复，怎样恢复？',
  conflict: '发生并发冲突时，以哪一方的结果为准？', filters: '多个筛选条件怎样组合？',
  reset: '如何清空条件并恢复初始结果？', progress: '如何展示进度和最终结果？',
  retry: '允许何时重试，如何避免重复执行？', cancellation: '在哪些状态可以取消？',
  limits: '允许哪些文件类型和大小？', visibility: '各角色能看到哪些数据？', denial: '拒绝访问时如何处理？',
};

export const featureSchema = z.strictObject({
  id, title: text.max(160), kind: z.enum(Object.keys(rules)), expected: text,
  needs: references, steps: references, edges: references,
  decisions: z.record(id, z.strictObject({
    source: z.enum(['confirmed', 'fact', 'default', 'excluded', 'na', 'open']), value: text, evidence: text.optional(),
  })),
  page: z.strictObject({ id, route: z.string().max(512).regex(/^\/(?!\/)[^\s\\]*$/), states: list,
    entry: entrySchema.optional(), controls: z.array(entrySchema).min(1).max(64 * 16).optional(),
    journeys: journeysSchema.optional(), interaction: interactionSchema }).optional(),
  operationId: text.max(160).optional(),
  modules: z.array(z.enum(moduleIds)).max(moduleIds.length).optional(),
  machine: machine.optional(),
});

export function serviceFlow(flow) {
  return Boolean(flow?.features?.length) && flow.features.every(f => !f.page && f.operationId);
}

export const requirementsGuide = `Use brief.version=2. Every new or affected flow needs features, one per distinct user action or service behavior. Stable globally unique kebab IDs. Every audience need, step and edge case must be covered by 1-based indexes. Give each feature at least one of each. Split compound steps, include genuine negative cases. Format:
{id,title,kind,expected,needs:[1],steps:[1],edges:[1],page:{id,route,states:["default"]},operationId?,decisions:{key:{source,value}},machine?}.
Use a stable concrete page ID, route starting with / (dynamic segments or query values as :id), and observable state slugs. Include each required state, including confirmations and errors. Only background operations can omit page and must give operationId. Use the most specific kind. Required decision keys by kind: ${JSON.stringify(rules)}. Use lower-kebab-case for all decision keys, including optional ones. Source is confirmed (explicit user decision), fact (cite established behavior), default (only reversible, justify), excluded or na (explain why), open (value is a question). Never invent user choices. Each value is nonempty.
For nested Web controls, within may be an ordered array of up to six {role,name?} ancestors from outermost to innermost. For a cross-page button or link with explicitly retained values, optionally give the primary entry transfer:{feature:destinationFeatureId,state:destinationState,carry:[{key,from:{depth?,role,name,read},to:{role,name,read}}]}. Use exact accessible names and read text or value. Depth 0 searches the source page, 1 the first ancestor, default the innermost. Destination fields are inside the destination feature. Only bind values that must be identical after navigation.
For async and cancel include machine:{states:[slug],events:[slug],initial,terminal:[slug],transitions:[{from,event,to}],forbidden?:[{from,to}]}. For each nonterminal and event include exactly one transition, to:null if rejected. All states reachable and able to reach a terminal. Forbidden pairs must have no path. Use a machine for other lifecycles too. Preserve unmodified baseline flows exactly. Only remove a previously confirmed feature when explicitly requested and record {id,reason} in that flow's removedFeatures. Do not assume defaults for ${[...explicitDecisions].join(', ')}.`;

function distinct(values, context) {
  const result = new Set(values);
  assert(result.size === values.length, '重复引用 ' + context);
  return result;
}

// BFS keeps a shortest reproducible event sequence for every reachable state.
function pathsFrom(origin, outgoing) {
  const paths = new Map([[origin, origin]]);
  for (const [state, path] of paths) {
    for (const { event, to } of outgoing.get(state)) {
      if (to && !paths.has(to)) paths.set(to, path + ' → ' + event + ' → ' + to);
    }
  }
  return paths;
}

function checkMachine(feature) {
  const m = feature.machine;
  const problem = feature.id + ' · ';
  assert(m || !['async', 'cancel'].includes(feature.kind), problem + '需要生命周期 machine');
  if (!m) return;
  const states = distinct(m.states, problem + 'states');
  const events = distinct(m.events, problem + 'events');
  const terminal = distinct(m.terminal, problem + 'terminal');
  assert(states.has(m.initial) && !terminal.has(m.initial) && m.terminal.every(s => states.has(s)), problem + '初始状态或终态无效');
  const outgoing = new Map(m.states.map(s => [s, []]));
  const pairs = new Set();
  for (const edge of m.transitions) {
    const { from, event, to } = edge;
    const key = from + '/' + event;
    assert(states.has(from) && !terminal.has(from) && events.has(event) && (to === null || states.has(to)),
      problem + '无效转换 ' + key + ' → ' + to);
    assert(!pairs.has(key), problem + '冲突转换 ' + key);
    pairs.add(key);
    outgoing.get(from).push(edge);
  }
  const reached = pathsFrom(m.initial, outgoing);
  const canFinish = new Set(terminal);
  for (const state of canFinish) {
    for (const edge of m.transitions) if (edge.to === state) canFinish.add(edge.from);
  }
  for (const state of states) {
    assert(reached.has(state), problem + '不可达 ' + state);
    if (terminal.has(state)) continue;
    for (const event of events) {
      assert(pairs.has(state + '/' + event), problem + '未定义 ' + reached.get(state) + ' → ' + event);
    }
    assert(canFinish.has(state), problem + '无法结束 ' + reached.get(state));
  }
  for (const { from, to } of m.forbidden ?? []) {
    assert(states.has(from) && states.has(to), problem + '未知约束状态 ' + from + '/' + to);
    const witness = pathsFrom(from, outgoing).get(to);
    assert(!witness, problem + '违反禁止路径 ' + witness);
  }
  return { transitions: m.transitions.length, paths: Object.fromEntries(reached) };
}

function requireCoverage(items, covered, context) {
  items.forEach((_, index) => assert(covered.has(index + 1), context + ' 未覆盖第 ' + (index + 1) + ' 项'));
}

export function inspectRequirements(brief, run, { partial = false } = {}) {
  const rows = [], questions = [];
  const ids = new Set(), needs = new Map(), routes = new Map(), pages = new Map();
  const entries = new Set();
  const retired = new Set();
  const incremental = run.mode === 'incremental';
  for (const flow of brief.flows) {
    if (flow.removedFeatures !== undefined) {
      assert(incremental && Array.isArray(flow.removedFeatures), flow.id + ' 只可在增量规格中移除功能');
      for (const item of flow.removedFeatures) {
        assert(removedFeatureSchema.safeParse(item).success && !retired.has(item.id), flow.id + ' 移除功能需指明唯一 ID 和理由');
        retired.add(item.id);
      }
    }
    const changed = !incremental || brief.changedFlowIds.includes(flow.id);
    if (!changed && flow.features === undefined) continue;
    assert(Array.isArray(flow.features) && flow.features.length, flow.id + ' 缺少 features');
    assert(flow.edgeCases.length, flow.id + ' 缺少边界情况');
    const audience = brief.audiences.find(a => a.id === flow.audienceId);
    const covered = { needs: needs.get(flow.audienceId) ?? new Set(), steps: new Set(), edges: new Set() };
    needs.set(flow.audienceId, covered.needs);
    for (const input of flow.features) {
      const parsed = featureSchema.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(flow.id + '/' + (input?.id ?? '?') + ' ' + issue.path.join('.') + ' ' + issue.message);
      }
      const f = parsed.data;
      assert(!ids.has(f.id), '重复功能 ' + f.id);
      ids.add(f.id);
      for (const [key, limit] of [['needs', audience?.needs.length], ['steps', flow.steps.length], ['edges', flow.edgeCases.length]]) {
        for (const n of distinct(f[key], f.id + '/' + key)) {
          assert(n <= limit || (partial && limit === undefined), f.id + '/' + key + ' 越界 ' + n);
          covered[key].add(n);
        }
      }
      assert(f.page || f.operationId, f.id + ' 需要页面或后台 operationId');
      if (f.page) {
        distinct(f.page.states, f.id + '/states');
        const perState = new Map(), local = new Set();
        for (const entry of [f.page.entry, ...(f.page.controls ?? [])].filter(Boolean)) {
          assert(flow.platform === 'web' && f.page.states.includes(entry.state), f.id + ' 入口必须匹配 Web 页面状态');
          if (entry !== f.page.entry) {
            const count = (perState.get(entry.state) ?? 0) + 1;
            assert(count <= 16, f.id + '/' + entry.state + ' 每个页面状态最多 16 个附加控件');
            perState.set(entry.state, count);
          }
          const key = JSON.stringify([flow.audienceId, f.page.route, entry.state, entry.role, entry.name,
            [entry.within ?? []].flat().map(region => [region.role, region.name])]);
          // A shared navigation control may also be the primary entry of a
          // different feature. Neither observation can replace the other.
          assert(!local.has(key), f.id + ' 页面入口重复');
          local.add(key);
          if (entry === f.page.entry) {
            assert(!entries.has(key), f.id + ' 页面入口重复');
            entries.add(key);
          }
        }
        const pageKey = flow.platform + '/' + f.page.id, routeKey = flow.platform + f.page.route;
        assert((!pages.has(pageKey) || pages.get(pageKey) === f.page.route) &&
          (!routes.has(routeKey) || routes.get(routeKey) === f.page.id), f.id + ' 页面路由冲突');
        pages.set(pageKey, f.page.route);
        routes.set(routeKey, f.page.id);
      }
      const lifecycle = checkMachine(f);
      if (f.modules) distinct(f.modules, f.id + '/modules');
      const additional = { ...moduleDecisions(f, run, changed) };
      if (run.protocolVersion >= 30 && changed && f.page?.journeys) {
        const rule = brief.assurance?.rules?.find(r => r.feature === f.id);
        for (const { key, question, output } of priceCombinations(f, rule)) {
          if (!output) additional[key] = question;
        }
      }
      const keys = new Set([...rules[f.kind], ...Object.keys(additional), ...Object.keys(f.decisions)]);
      const decisions = { ...f.decisions };
      let resolved = 0;
      for (const key of keys) {
        const decision = Object.hasOwn(f.decisions, key) && f.decisions[key];
        if (decision && decision.source !== 'open' && !unresolved.test(decision.value.trim()) &&
          !((explicitDecisions.has(key) || Object.hasOwn(additional, key)) && decision.source === 'default')) { resolved++; continue; }
        const question = decision?.source === 'open' ? decision.value : additional[key] ?? prompts[key] ?? key;
        decisions[key] = { source: 'open', value: question };
        questions.push({ id: decisionId(f.id, key), text: ('「' + f.title + '」' + question).slice(0, 1200), featureId: f.id, key });
      }
      if (run.platforms.includes(flow.platform)) {
        rows.push({ id: f.id, title: f.title, kind: f.kind, platform: flow.platform, flowId: flow.id,
          actor: flow.audienceId, page: f.page, operationId: f.operationId, required: keys.size, resolved,
          expected: f.expected, decisions,
          ...lifecycle });
      }
    }
    requireCoverage(flow.steps, covered.steps, flow.id + '/steps');
    requireCoverage(flow.edgeCases, covered.edges, flow.id + '/edges');
  }
  for (const key of retired) assert(!ids.has(key), key + ' 不可同时声明保留和移除');
  for (const a of brief.audiences) {
    const linked = brief.flows.filter(f => f.audienceId === a.id);
    if (!incremental || (!partial && linked.every(f => f.features))) {
      requireCoverage(a.needs, needs.get(a.id) ?? new Set(), a.id + '/needs');
    }
  }
  const scope = inspectScope(brief, run, rows, questions);
  const tables = inspectTables(brief, run, rows, questions, decisionId);
  const entriesToCheck = entryCases(rows);
  const web = compileJourneys(rows, entriesToCheck, run, brief, tables);
  if (!questions.length && brief.assurance !== undefined) deriveScenarios(brief, run, rows, web.webJourneys);
  const handoffs = questions.length ? [] : compileHandoffs(brief, run, rows, web.webJourneys);
  const industry = inspectIndustry(brief, run, rows, questions.length);
  return { version: 2, rows, questions, ...web,
    ...(handoffs.length && { webHandoffs: handoffs }),
    ...(tables.length && { decisionTables: tables.map(t => t.summary) }), ...(scope && { scope, reviewCases: reviewCases(scope, rows) }),
    ...(industry.length && { industry }),
    ...(entriesToCheck.length && { entryCases: entriesToCheck }) };
}

export function traceRequirements(brief, run, { pages, cases, operations } = {}) {
  const report = inspectRequirements(brief, run);
  assert(!report.questions.length, report.questions[0]?.text);
  const byId = new Map(report.rows.map(row => [row.id, row]));
  for (const row of report.rows) {
    if (pages && row.page) {
      const page = pages.find(p => p.id === row.page.id);
      assert(page && page.platform === row.platform && page.route === row.page.route && page.flowIds.includes(row.flowId),
        row.id + ' 缺少匹配页面 ' + row.page.id + ' ' + row.page.route);
      for (const state of row.page.states) assert(page.states.includes(state), row.id + ' 缺少页面状态 ' + state);
    }
    if (operations && row.operationId) assert(operations.has(row.operationId), row.id + ' 缺少接口 ' + row.operationId);
  }
  if (cases) {
    for (const c of cases) {
      if (!run.platforms.includes(c.platform) || c.featureIds === undefined) continue;
      assert(Array.isArray(c.featureIds), c.id + ' featureIds 必须是数组');
      for (const key of distinct(c.featureIds, c.id)) {
        const row = byId.get(key);
        assert(isSlug(key) && row && c.platform === row.platform && c.flowIds.includes(row.flowId), c.id + ' 无效功能 ' + key);
        if (c.kind === 'functional') (row.caseIds ??= []).push(c.id);
      }
    }
    for (const row of report.rows) assert(row.caseIds?.length, row.id + ' 未关联功能验收用例');
    if (report.scope) {
      report.reviewCases = reviewCases(report.scope, report.rows);
      const reserved = new Set(report.reviewCases.map(c => c.id));
      for (const c of cases) assert(!reserved.has(c.id), '验收编号与独立复核用例冲突 ' + c.id);
    }
  }
  return report;
}

// Keep the detailed model and witnesses in the workspace. Polls only need this projection.
export function requirementSummary(report) {
  const ruleCoverage = ruleSummary(report.rows);
  return { version: report.version, pending: report.questions.length,
    ...(ruleCoverage && { ruleCoverage }),
    ...(report.industry && { industry: report.industry }),
    ...(report.scope && { scope: report.scope, reviewCases: report.reviewCases }),
    ...(report.entryCases && { entryCases: report.entryCases }),
    ...(report.webCoverage && { webCoverage: report.webCoverage }),
    ...(report.webHandoffs && { webHandoffs: report.webHandoffs }),
    ...(report.webOutcomes && { webOutcomes: report.webOutcomes }),
    ...(report.decisionTables && { decisionTables: report.decisionTables }),
    rows: report.rows.map(({ paths, scenarios, ...row }) => ({ transitions: 0, ...row,
      ...(scenarios && { scenarioCount: scenarios.length }) })) };
}

export const featureEvidenceGuide = `Implement every applicable feature and its declared states on the exact page route. On Web set data-af-page to the page ID on the root and put data-af-feature and data-af-state on the actual visible control or result representing that feature and state. In the last registered Web E2E check for a feature, import { recordFeature } from .appfoundry/feature-probe.mjs and await recordFeature(functionalCaseId, locator) on the corresponding visible Playwright locator for EACH declared state. For companion controls check the whole visible region during the parent observation. For each non-companion entryCases item record its matching state on the exact enabled control, with the agreed accessible role, name and containing landmark. The worker queries it independently and requires a unique match. Exercise the approved behavior under applicable reviewCases challenges in the parent functional tests. Do not inject markers from tests. Exercise real actions, assert outcomes and relevant failure paths independently. For native and background operations verify interface effects and state transitions with actual device or service assertions. For transfer entries recordFeature performs the actual click after checking companions, then compares the source values against the destination feature. Pass dynamic record parameters as its optional third argument. Do not repeat the click. Never manufacture evidence.`;
export const evidenceGuide = `Read the worker's frozen .appfoundry/requirements.json alongside brief.json. ` + featureEvidenceGuide;
