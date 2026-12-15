import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { assert } from './stage-files.mjs';
import { checkScopeLinks } from './domain-scope.mjs';
import { approvalScenarios } from './kits/v1/scenarios.mjs';
import { inspectRuleCoverage, requireRuleCoverage } from './rule-coverage.mjs';
import { catalog } from './modules/index.mjs';
import { verifyReloadRequests } from './web-record-mapping.mjs';
import { verifyRecordPaths } from './record-markdown.mjs';
import { verifyFees } from './decision-markdown.mjs';
import { analyzeTable, decisionTableSchema, tableKey, verifyTableAmounts } from './decision-tables.mjs';
import { factsSchema, factValue, slug as id } from './scenario-schema.mjs';
import { handoffSchema } from './web-handoffs.mjs';

export { factsSchema };
const note = z.string().trim().min(1).max(1200).refine(value => !/^(?:tbd|todo|pending|未知|待定|待确认|\?+)$/i.test(value));
const platform = z.enum(['web', 'mobile']);
export const effectsSchema = z.record(id, z.enum(['keep', 'remove', 'write', 'notify']));
const journeySchema = z.strictObject({
  id, actor: id, given: z.array(id).min(1).max(24), event: id,
  outcome: z.enum(['accept', 'deny', 'reject', 'exception']), effects: effectsSchema, facts: factsSchema,
});
const ruleSchema = z.strictObject({
  feature: id, entity: id,
  decisionTable: decisionTableSchema.optional(),
  access: z.record(id, z.enum(['allow', 'deny'])),
  exceptions: z.array(z.strictObject({ edge: z.number().int().positive(), expected: note,
    facts: factsSchema.optional(), effects: effectsSchema.optional() })).min(1),
  facts: factsSchema.optional(),
  webFacts: z.record(id, z.strictObject({ source: id, value: factValue,
    currency: z.enum(['CNY', 'USD', 'EUR']).optional() }))
    .refine(facts => Object.keys(facts).length > 0 && Object.keys(facts).length <= 64).optional(),
  journeys: z.array(journeySchema).min(1).max(128).optional(),
  profile: z.literal('follow-approval').optional(),
  checks: z.record(id, z.union([z.array(z.string().min(1).max(180)).min(1).max(32),
    z.strictObject({ outside: note })])).optional(),
  effects: effectsSchema,
  success: id.optional(),
  confirmation: z.strictObject({ via: id.nullable(), event: id }).optional(),
  observable: z.record(id, id.nullable()).optional(),
  counterparts: z.partialRecord(platform, z.union([z.strictObject({ feature: id }), z.strictObject({ excluded: note })])).optional(),
});
export const assuranceSchema = z.strictObject({
  version: z.literal(1),
  links: z.array(z.union([
    z.strictObject({ source: id, targets: z.array(z.string().regex(/^[a-z0-9-]{1,80}(?:\.[a-z0-9-]{1,80})?$/)).min(1).max(256) }),
    z.strictObject({ source: id, excluded: note }),
    z.strictObject({ source: id, supersededBy: id }),
  ])).min(1).max(4096),
  rules: z.array(ruleSchema).max(512),
  webHandoffs: handoffSchema.optional(),
  industry: z.record(id, z.union([
    z.strictObject({ feature: id, refs: z.array(z.string().min(1).max(180)).min(1).max(32) }),
    z.strictObject({ outside: note }),
  ])).optional(),
});

export const assuranceGuide = `For the current change include brief.assurance={version:1,links,rules}. Use sourceLedger from Request data and add prd-1,prd-2,... for nonempty PRODUCT.md clauses in order, including headings. Split at newlines, 。！？!?；; and sentence-final periods followed by whitespace or Han text. Every source exactly once as {source,targets:["feature-id","feature-id.decision-key"]}, {source,excluded:"specific reason"} or for obsolete user input {source,supersededBy:"newer-answer-source"}. Trace every changed feature to BOTH user input and a PRD clause. Each confirmed decision needs its own explicit user link (for an answered decision link its actual answer). For fact include decision.evidence with a verbatim quote (4+ characters) from linked user input (repeat that quote in decision.value) or webLocalization. Excluded/na require reasons. Never self-certify.
Omit decision.evidence for every source except fact. For confirmed choices use the answer link, including when waiving confirmation.
One rule per changed feature: {feature,entity,access:{"actor-id":"allow"},exceptions:[{edge:1,expected:"specific outcome"}],effects:{}}. Include allow or deny for every audience of changed flows. Include every referenced edge. effects maps affected resource IDs to keep|remove|write|notify at success, {} for none. For multiple selected platforms give counterparts:{mobile:{feature:"matching-id"}} or {mobile:{excluded:"why"}} for every OTHER platform, symmetric across equivalents.
With a machine, give rule.success (terminal), transition.effects on EVERY accepted transition, {} if none. Edges entering success must have exactly rule.effects. For page machines map every state in rule.observable to its declared page state slug or null for internal states, including visible success. For cancel/delete model a machine, include keep/remove effects for retention and rule.confirmation:{via:"confirmation-state",event:"confirm"} that exclusively guards success. If keeping one resource and removing another, list both separately. Map via to a visible, noninitial confirmation state. Only explicit user authorization permits via:null. Even then event must match the transition entering success, e.g. the successful write if the initial click only starts it. No protected mutation before success.`;

export function contentDigest(value) {
  // JSONB storage can reorder keys. Arrays remain ordered.
  return createHash('sha256').update(JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest('hex');
}

export function sourceLedger({ idea, conversation = [] }, productMarkdown) {
  const sources = [];
  function add(prefix, raw, metadata) {
    let sequence = 0;
    for (const part of raw.split(/\r?\n|(?<=[。！？!?；;])|(?<=\.)(?=[\s\p{Script=Han}])/u)) {
      const text = part.trim();
      if (!text) continue;
      sources.push({ id: prefix + '-' + ++sequence, text, ...metadata });
    }
  }
  if (idea) add('idea', idea, { kind: 'idea' });
  conversation.forEach(({ questions, answers }, index) => answers.forEach(({ id, answer }, position) => {
    add('r' + (index + 1) + '-a' + (position + 1), answer, { kind: 'answer', round: index + 1, questionId: id,
      question: questions?.find(q => q.id === id)?.text });
  }));
  if (productMarkdown) add('prd', productMarkdown, { kind: 'prd' });
  assert(sources.length <= 4096, '规格条目超过 4096 项，请拆分本次范围。');
  return sources;
}

export function decisionId(feature, key) {
  return 'decision-' + createHash('sha256').update(feature + '/' + key).digest('hex').slice(0, 20);
}

function exactKeys(actual, expected, label) {
  const fields = new Set(actual);
  assert(actual.length === fields.size, label + ' 重复条目');
  for (const key of expected) assert(fields.has(key), label + ' 缺少 ' + key);
  for (const key of actual) assert(expected.has(key), label + ' 未声明 ' + key);
}

function validateMachine(f, row, rule) {
  const { machine: m, page, id } = f;
  const { confirmation, success, observable, effects } = rule;
  const destructive = ['cancel', 'delete'].includes(f.kind);
  if (destructive) {
    assert(m && confirmation, id + ' 需要确认条件和生命周期');
    assert(Object.values(effects).some(v => v === 'keep' || v === 'remove'), id + ' 需要明确保留或移除的资源');
  }
  if (!m) {
    assert(!success && !confirmation && !observable, id + ' 缺少状态机');
    return;
  }
  assert(m.terminal.includes(success), id + ' 需要成功终态');
  if (page) {
    assert(observable, id + ' 缺少状态到页面的映射');
    exactKeys(Object.keys(observable), new Set(m.states), id + ' observable');
    for (const state of Object.values(observable)) {
      assert(state === null || page.states.includes(state), id + ' 缺少页面状态 ' + state);
    }
    assert(observable[success], id + ' 成功结果必须可见');
  } else assert(!observable, id + ' 后台功能不可声明页面状态');
  if (confirmation) {
    const { via, event } = confirmation;
    assert(m.events.includes(event) && (via === null || (via !== m.initial && m.states.includes(via) && !m.terminal.includes(via))),
      id + ' 无效确认条件');
    assert(!via || !page || (observable[via] && observable[via] !== observable[success]), id + ' 确认状态必须单独可见 ' + via);
  }
  for (const edge of m.transitions) {
    const { from, event, to } = edge;
    const witness = id + ' ' + row.paths[from] + ' → ' + event + ' → ' + (to ?? 'reject');
    if (to === success && confirmation) {
      assert((confirmation.via === null || from === confirmation.via) && event === confirmation.event,
        '绕过确认 ' + witness);
    }
    if (to === null) {
      assert(!Object.keys(edge.effects ?? {}).length, '拒绝操作不可产生副作用 ' + witness);
      continue;
    }
    assert(edge.effects, '未定义副作用 ' + witness);
    if (to === success) assert(isDeepStrictEqual(edge.effects, effects), '成功副作用冲突 ' + witness);
    else for (const [resource, action] of Object.entries(edge.effects)) {
      assert(action === 'keep' || !Object.hasOwn(effects, resource), '提前修改受保护资源 ' + resource + ' ' + witness);
    }
  }
}

// Enumerate the finite decision table, including rejected events and terminal states.
// A denied actor never takes the transition and cannot cause side effects.
function generateScenarios(f, rule, actors, add) {
  const m = f.machine;
  const transitions = new Map(m?.transitions.map(edge => [edge.from + '/' + edge.event, edge]));
  for (const actor of actors) {
    const denied = rule.access[actor] === 'deny';
    if (m) {
      for (const from of m.states) for (const event of m.events) {
        const edge = transitions.get(from + '/' + event);
        const reject = denied || !edge?.to;
        add({ actor, from, event, to: reject ? from : edge.to, outcome: denied ? 'deny' : reject ? 'reject' : 'accept',
          effects: reject ? {} : edge.effects,
          ...(!reject && edge.to === rule.success && rule.facts && { facts: rule.facts }) });
      }
    } else add({ actor, outcome: denied ? 'deny' : 'accept', effects: denied ? {} : rule.effects,
      ...(!denied && rule.facts && { facts: rule.facts }) });
    if (!denied) for (const { edge, facts, effects } of rule.exceptions) {
      add({ actor, outcome: 'exception', edge, ...(facts && { facts }), ...(effects && { effects }) });
    }
  }
  const names = new Set(), inputs = new Set();
  for (const { id, ...journey } of rule.journeys ?? []) {
    const key = JSON.stringify([journey.actor, journey.given, journey.event]);
    assert(!names.has(id) && !inputs.has(key), f.id + ' 重复的场景或操作序列 ' + id);
    assert(actors.has(journey.actor), f.id + ' 场景角色未定义 ' + journey.actor);
    assert(rule.access[journey.actor] !== 'deny' || journey.outcome === 'deny', f.id + ' 场景违反权限规则 ' + id);
    assert(journey.outcome !== 'deny' || !Object.keys(journey.effects).length, f.id + ' 拒绝时不可产生副作用 ' + id);
    names.add(id);
    inputs.add(key);
    add({ journey: id, ...journey });
  }
}

export function deriveScenarios(brief, run, rows, webJourneys) {
  const parsed = assuranceSchema.safeParse(brief.assurance);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error('brief.assurance.' + issue.path.join('.') + ' ' + issue.message);
  }
  const { rules } = parsed.data;
  const affected = brief.flows.filter(flow => run.mode !== 'incremental' || brief.changedFlowIds.includes(flow.id));
  const actors = new Set(affected.map(flow => flow.audienceId));
  const features = new Map(affected.flatMap(flow => flow.features.map(f => [f.id, f])));
  const byId = new Map(rows.map(row => [row.id, row]));
  const byFeature = new Map(rules.map(rule => [rule.feature, rule]));
  exactKeys(rules.map(rule => rule.feature), new Set(features.keys()), '功能规则');
  const conflicts = [];
  for (const rule of rules) {
    const row = byId.get(rule.feature);
    assert(!rule.webFacts || (run.protocolVersion >= 28 && row.platform === 'web'),
      rule.feature + ' webFacts require a v28 Web feature');
    assert(!rule.checks || run.protocolVersion >= 16, rule.feature + ' checks 需要协议 v16');
    exactKeys(Object.keys(rule.access), actors, rule.feature + ' · 权限');
    if (rule.access[row.actor] !== 'allow') conflicts.push(rule.feature + ' · 主角色无权限 ' + row.actor);
  }
  assert(!conflicts.length, conflicts.slice(0, 24).join('\n'));
  let count = 0, bytes = 0;
  for (const rule of rules) {
    const f = features.get(rule.feature), row = byId.get(f.id);
    const label = f.id + ' · ';
    exactKeys(rule.exceptions.map(e => e.edge), new Set(f.edges), label + '异常结果');
    const others = new Set(run.platforms.filter(p => p !== row.platform));
    exactKeys(Object.keys(rule.counterparts ?? {}), others, label + '平台');
    for (const p of others) {
      const { feature } = rule.counterparts[p];
      if (!feature) continue;
      const other = byFeature.get(feature);
      assert(byId.get(feature)?.platform === p && other?.counterparts?.[row.platform]?.feature === f.id &&
        other.entity === rule.entity && features.get(feature).kind === f.kind &&
        isDeepStrictEqual(other.access, rule.access) && isDeepStrictEqual(other.effects, rule.effects),
      label + p + ' 对应功能或权限、副作用不一致');
    }
    validateMachine(f, row, rule);
    row.rule = rule;
    for (const [key, decision] of Object.entries(row.decisions)) {
      if (decision.source === 'fact') assert(decision.evidence?.trim().length >= 4, f.id + '.' + key + ' 缺少可核对的事实引用 evidence');
      checkClaims(row, key, []);
    }
    row.scenarios = [];
    const add = scenario => {
      assert(++count <= 12000, '超过 12000 个场景，请拆分本次范围。');
      bytes += Buffer.byteLength(JSON.stringify(scenario));
      assert(bytes <= 3_000_000, '场景表超过 3 MB，请拆分本次范围。');
      row.scenarios.push(scenario);
    };
    generateScenarios(f, rule, actors, add);
    if (rule.profile) {
      assert(run.protocolVersion >= 15 && f.modules?.includes(catalog.profiles[rule.profile]) && Object.values(rule.effects).includes('write'),
        f.id + ' 关注审批场景需要 social 模块和写入效果');
      const resources = Object.keys(rule.effects);
      if (run.protocolVersion >= 16) assert(resources.length === 1, f.id + ' 关注审批模板只允许一个 write 资源，其他副作用请用独立 journey 验证');
      for (const scenario of approvalScenarios(row, rule.effects)) {
        if (run.protocolVersion >= 16) {
          scenario.resource = resources[0];
          if (scenario.layer === 'web-e2e') scenario.facts = { ...scenario.facts,
            feedback: scenario.outcome === 'accept' ? 'approved' : 'stale' };
        }
        add(scenario);
      }
    }
  }
  if (run.protocolVersion >= 16) {
    inspectRuleCoverage(brief, run, rows, webJourneys);
    // A supplied pre-v16 document has no bindings anywhere. Once the document
    // opts in, dropping a complete checks object must not waive that feature.
    if (rules.some(rule => rule.checks || rule.profile)) requireRuleCoverage(rows);
  }
}

// Conservative guards for unambiguous, one-sided claims. Mixed policies (for
// example, keep files but delete logs) need per-resource review.
function polarity(text, positive, negative) {
  return Number(positive.test(text)) - Number(negative.test(text));
}

function checkClaims(row, key, inputs) {
  const { rule, id, decisions } = row;
  const texts = [decisions[key].value, ...inputs.map(input => input.text)];
  if (key === 'retention') {
    const actions = Object.values(rule.effects);
    const policy = Number(actions.includes('keep')) - Number(actions.includes('remove'));
    const signs = texts.map(t => polarity(t
      // The object of "keep" can be an empty state, not retained records.
      .replace(/\bkeep (?:it|them|the (?:history|list|folder)) empty\b/gi, '清空')
      .replace(/不(?:得|会|要|可)?删除|\b(?:do not|never|don't) (?:delete|purge|erase)\b/gi, '保留')
      .replace(/不(?:再|必|会)?保留|\b(?:do not|never|don't) (?:keep|retain|preserve)\b/gi, '删除'),
    /保留|保全|\b(?:preserve|retain|keep)\b/i, /删除|清空|清除|销毁|\b(?:delete|purge|erase)\b/i));
    const mixed = actions.includes('keep') && actions.includes('remove');
    assert(mixed || (!(signs.includes(1) && signs.includes(-1)) && !(policy && signs.includes(-policy))), id + ' 保留策略与原文或副作用冲突');
  }
  if (key === 'confirmation' && rule.confirmation?.via === null) {
    const basis = inputs.length ? inputs.filter(i => i.kind !== 'prd').map(i => i.text) : texts;
    // Strip only the negated phrase. A later clause may still require confirmation.
    const waiver = /(?:无需|不需要?|不必)(?:二次|再次)?确认|直接执行|\b(?:without|no) confirmation\b/gi;
    assert(basis.some(t => t.search(waiver) !== -1) &&
      !texts.some(t => /二次确认|必须(?:再次)?确认|require[sd]? confirmation/i.test(t.replace(waiver, ''))),
    id + ' 免确认缺少明确依据');
  }
}

export function compileAssurance({ brief, productMarkdown, revision }, run, report, webLocalization) {
  assert(brief.assurance && report.questions.length === 0, '需要完整的 brief.assurance 和已解决的决策。');
  const sources = sourceLedger(run, productMarkdown);
  verifyFees(brief, run, sources);
  verifyRecordPaths(brief, run, sources);
  verifyReloadRequests(brief, run, sources);
  const links = brief.assurance.links;
  const bySource = new Map(links.map(link => [link.source, link]));
  checkScopeLinks(report.scope, sources, bySource);
  const ledger = new Map(sources.map(source => [source.id, source]));
  exactKeys(links.map(link => link.source), new Set(ledger.keys()), '来源追踪');
  const rows = report.rows.filter(row => row.rule);
  const features = new Map(rows.map(row => [row.id, row]));
  const inputs = new Map();
  for (const link of links) {
    const item = ledger.get(link.source);
    if (link.supersededBy) {
      const later = ledger.get(link.supersededBy);
      assert(item.kind !== 'prd' && later?.kind === 'answer' && later.round > (item.round ?? 0),
        item.id + ' 必须由后续轮次的真实回答替代');
    }
    if (!link.targets) continue;
    assert(new Set(link.targets).size === link.targets.length, item.id + ' 重复关联');
    for (const target of link.targets) {
      const [feature, key] = target.split('.');
      const row = features.get(feature);
      assert(row && (!key || Object.hasOwn(row.decisions, key)), item.id + ' 引用了未知功能或决策 ' + target);
      for (const ref of new Set([feature, target])) {
        if (!inputs.has(ref)) inputs.set(ref, new Set());
        inputs.get(ref).add(item);
      }
    }
  }
  const bindings = [];
  for (const row of rows) {
    const featureInputs = [...(inputs.get(row.id) ?? [])];
    assert(featureInputs.some(item => item.kind !== 'prd'), row.id + ' 缺少用户原始要求或回答');
    assert(featureInputs.some(item => item.kind === 'prd'), row.id + ' 缺少 PRD 条目');
    const table = row.rule.decisionTable && analyzeTable(row.rule.decisionTable, row.id);
    if (table) verifyTableAmounts(table, ledger);
    for (const [key, decision] of Object.entries(row.decisions)) {
      const target = row.id + '.' + key;
      const refs = [...(inputs.get(target) ?? [])];
      const user = refs.filter(item => item.kind !== 'prd');
      const questionId = decisionId(row.id, key);
      const answer = sources.findLast(item => item.questionId === questionId);
      if (answer) {
        const current = bySource.get(answer.id);
        if (run.protocolVersion >= 30 && /^table-[0-9a-f]{16}$/.test(key)) {
          const match = table?.cases.find(c => tableKey(c.when) === key);
          assert(match && user.some(s => match.sources.includes(s.id) &&
            ((s.questionId === questionId && s.round === answer.round) || s.id === current.supersededBy)),
          target + ' must bind the resolved table row to the latest answer');
        }
        assert(user.some(item => item.questionId === questionId && item.round === answer.round) ||
          (current.supersededBy && user.some(item => item.id === current.supersededBy)), target + ' 未关联最新回答 ' + answer.id);
      }
      if (decision.source === 'confirmed') assert(user.length, target + ' 缺少用户依据');
      if (decision.source === 'fact') {
        const quote = decision.evidence?.trim();
        assert(quote?.length >= 4 && ((user.some(item => item.text.includes(quote)) && decision.value.includes(quote)) || webLocalization?.includes(quote)),
          target + ' 缺少可核对的事实引用 evidence');
      } else assert(!decision.evidence, target + ' 只有 fact 可以使用 evidence');
      checkClaims(row, key, refs);
      bindings.push({ target, digest: contentDigest({ decision, rule: row.rule, refs }), sources: refs.map(item => item.id) });
    }
  }
  const digest = approvalDigest({ revision, brief, productMarkdown }, run);
  const previous = new Map(run.previousBindings?.map(binding => [binding.target, binding.digest]));
  const current = new Map(bindings.map(binding => [binding.target, binding.digest]));
  const changed = run.previousBindings && [...new Set([...previous.keys(), ...current.keys()])]
    .filter(target => previous.get(target) !== current.get(target));
  return { revision, digest, bindings, ...(changed && { changed }), ledger: sources.map(item => ({ ...item, ...bySource.get(item.id) })) };
}

export function approvalDigest({ revision, brief, productMarkdown, probes, referenceImages }, run) {
  return contentDigest({ revision, brief, productMarkdown, sources: sourceLedger(run, productMarkdown),
    ...(probes && { probes }),
    ...(referenceImages && { referenceImages }),
    ...(run.scopeTopics && { scopeTopics: run.scopeTopics }),
    mode: run.mode, platforms: [...run.platforms].sort(), ...(run.market && { market: run.market }) });
}

export function receipt(review, source) {
  const { digest, revision, bindings, ledger } = review;
  return { source, revision, digest, bindings, ...(review.probes && { probes: review.probes }), acceptedAt: new Date().toISOString(),
    ...(review.referenceImages && { referenceImages: review.referenceImages }),
    sources: ledger.map(({ text, question, ...item }) => ({ ...item, hash: contentDigest({ text, question }) })) };
}
