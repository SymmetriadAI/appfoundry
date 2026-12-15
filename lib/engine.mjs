import { createHash, randomUUID } from 'node:crypto';
import { basename, isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CURRENT_PROTOCOL_VERSION, DEFAULT_MODEL, MODEL_ID, MODEL_EFFORTS, STAGE_GRAPH, STAGE_IDS, STAGES } from './catalog.mjs';
import { assessConfirmedSpec, MAX_PRODUCT_BYTES } from './confirmed-spec.mjs';
import { approvalDigest, receipt, sourceLedger } from './assurance.mjs';
import { industryCandidates, requireIndustry } from './industry-rules.mjs';
import { flowExamples, prepareFlowBrief } from './user-flows.mjs';
import { prepareWebBrief } from './web-mapping.mjs';
import { designReviewActions, designSelection } from './design-reviews.mjs';
import { markets, planModules } from './product-modules.mjs';
import { inspectRequirements, requirementSummary } from './requirements.mjs';
import { validateBriefData } from './stage-validation.mjs';
import { inventory, scopeDirection, scopeProgress, scopeTopicsSchema } from './domain-scope.mjs';
import { canExtendRepair, hasDirectionImages, hasReviewScreens, prototypeBudget } from './acceptance-policy.mjs';
import { advance, enqueue, LEASE_MS, record, retryStages } from './scheduler.mjs';

export { hasReviewScreens, LEASE_MS, record };
const TERMINAL = ['completed', 'cancelled'];

export class WorkflowError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requiredText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || value.includes('\0')) {
    throw new WorkflowError(400, `${label}须为 1–${max} 个字符。`);
  }
  return value.trim();
}

export function modelOverrides(models) {
  if (!models || typeof models !== 'object' || Array.isArray(models)) {
    throw new WorkflowError(400, '模型配置必须是按阶段索引的对象。');
  }
  return Object.fromEntries(Object.entries(models).map(([id, value]) => {
    if (!STAGE_IDS.includes(id) || !value || typeof value !== 'object' ||
      typeof value.model !== 'string' || !MODEL_ID.test(value.model) ||
      !MODEL_EFFORTS.includes(value.effort)) {
      throw new WorkflowError(400, `模型配置无效（${id}）。`);
    }
    return [id, { model: value.model, effort: value.effort }];
  }));
}

function getRun(state, id) {
  if (!Object.hasOwn(state.runs, id)) throw new WorkflowError(404, '找不到该运行。');
  return state.runs[id];
}

function heartbeat(lastSeen = null) {
  return { online: Boolean(lastSeen && Date.now() - Date.parse(lastSeen) < LEASE_MS), lastSeen };
}

function assignedWorker(run, workers) {
  return run.workerId && !TERMINAL.includes(run.status)
    ? { assignedWorker: heartbeat(workers?.[run.workerId]) } : {};
}

function published(run, workers) {
  const { designSelection, lease, next, workerId, previousReview, parallelCommits, verifyBase, pendingSpec, pendingDelivery, startRequest, specRequest, expectedBaseCommit, requirementsDraft, approvedProduct, previousBindings, ...visible } = run;
  return { ...visible, ...(run.requirementsReview && { requirementsReview: { ...run.requirementsReview, brief: requirementsDraft } }),
    ...(pendingDelivery && { finalizingDelivery: true }), ...assignedWorker(run, workers) };
}

function summary(run, workers) {
  const { id, title, mode, platforms, status, createdAt, updatedAt, currentStage, repoPath } = run;
  return { id, title, mode, platforms, status, createdAt, updatedAt, currentStage, repoPath,
    ...(run.market && { market: run.market }), ...(run.modulePlan && { resolvedMarket: run.modulePlan.market }),
    ...(run.requirementsReview && { pendingRequirements: true }), ...(run.workflow && { workflow: run.workflow }), ...assignedWorker(run, workers) };
}

function digest(input) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function startContent({ title, idea, mode, platforms, repoPath, models, maxRepairs, reviewGates, market, scopeTopics }) {
  return {
    title, idea, mode, platforms: [...platforms].sort(), repoPath,
    ...(scopeTopics && { scopeTopics }),
    models: Object.fromEntries(Object.entries(models).sort(([a], [b]) => a.localeCompare(b))),
    ...(market && { market }), maxRepairs, ...(reviewGates?.length && { reviewGates }),
  };
}

function requestRecord(id, content) {
  if (id === undefined) return undefined;
  if (typeof id !== 'string' || !/^([a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i.test(id)) {
    throw new WorkflowError(400, '请求编号须为 UUID。');
  }
  return { id: id.toLowerCase(), digest: digest(content) };
}

async function enqueueRun(store, run) {
  const request = run.startRequest ?? run.specRequest;
  const result = await store.transact(state => {
    if (request) {
      const previous = Object.values(state.runs).find(item => (item.startRequest ?? item.specRequest)?.id === request.id);
      if (previous) {
        if ((previous.startRequest ?? previous.specRequest).digest !== request.digest) {
          throw new WorkflowError(409, '此请求编号已用于另一份运行请求。');
        }
        return published(previous, state.workers);
      }
    }
    // Snapshot the instance selection after deduplication and in the same
    // transaction as enqueue. Supabase may replay this callback after a race.
    const selection = designSelection(state.designReviews);
    const queued = selection ? { ...run, designSelection: selection } : run;
    state.runs[run.id] = queued;
    return published(queued, state.workers);
  }, { requestId: request?.id });
  if (result.archive) {
    const state = await store.read({ runId: result.id });
    return published(state.runs[result.id], state.workers);
  }
  return result;
}

const briefUsesRuleChecks = brief => brief.assurance?.rules?.some(rule => rule.checks || rule.profile);

function requestedMarket(market = 'auto') {
  if (!markets.includes(market)) throw new WorkflowError(400, '产品受众必须为 auto、tob、toc 或 mixed。');
  return market === 'auto' ? {} : { market };
}

function requestedTopics(scopeTopics, mode) {
  if (scopeTopics === undefined) return {};
  const result = scopeTopicsSchema.safeParse(scopeTopics);
  if (mode !== 'new' || !result.success) throw new WorkflowError(400, '自定义清单仅适用于新项目，需要 1–48 个不同编号的范围项、名称和复核条件。');
  return { scopeTopics: result.data };
}

function newRun({ title, idea, market, scopeTopics, mode = 'new', platforms, repoPath, models = {}, maxRepairs = 3, reviewGates = [], workflow, directBuild }) {
  title = requiredText(title, '项目名称', 100);
  idea = requiredText(idea, '项目想法', 12_000);
  if (!['new', 'incremental'].includes(mode)) throw new WorkflowError(400, '运行模式无效。');
  if (!Array.isArray(platforms) || !platforms.length || platforms.some(p => !['web', 'mobile'].includes(p))) {
    throw new WorkflowError(400, '请选择 Web 或原生移动端。');
  }
  if (mode === 'incremental') {
    repoPath = requiredText(repoPath, '仓库路径', 2048);
    if (!isAbsolute(repoPath)) throw new WorkflowError(400, '增量运行需要工作器上的绝对仓库路径。');
  } else if (repoPath != null && repoPath !== '') {
    throw new WorkflowError(400, '新项目由工作器创建独立仓库。');
  }
  if (!Number.isInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > 8) {
    throw new WorkflowError(400, '自动修复次数须为 0 到 8 的整数。');
  }
  if (!Array.isArray(reviewGates) || new Set(reviewGates).size !== reviewGates.length ||
      reviewGates.some(gate => !['direction', 'prototype'].includes(gate))) {
    throw new WorkflowError(400, '设计确认设置无效。');
  }
  if (reviewGates.includes('direction') && (mode !== 'new' || !platforms.includes('web'))) {
    throw new WorkflowError(400, '视觉方向确认仅适用于包含 Web 的新项目。');
  }
  if (workflow !== undefined || directBuild !== undefined) throw new WorkflowError(400, '启动参数不支持流程选择。');
  const now = new Date().toISOString();
  return {
    id: randomUUID(), title, idea, mode, platforms: [...new Set(platforms)],
    repoPath: mode === 'incremental' ? repoPath : null, workspace: null, baseCommit: null,
    deliveryCommit: null, checkpoint: null, protocolVersion: CURRENT_PROTOCOL_VERSION, reviewPolicy: 1,
    ...requestedMarket(market), ...requestedTopics(scopeTopics, mode),
    workflow: 'relaxed', stageGraph: STAGE_GRAPH,
    ...(reviewGates.length && { reviewGates: [...reviewGates].sort() }),
    status: 'queued', currentStage: 'discovery', next: ['discovery'],
    stages: Object.fromEntries(STAGE_IDS.map(id => [id, { status: 'pending', attempt: 0 }])),
    models: modelOverrides(models), createdAt: now, updatedAt: now,
    questions: [], conversation: [], answers: [], artifacts: [], events: [],
    repairCount: 0, maxRepairs, verification: null, error: null,
  };
}

export function createController(store, { requiresAuth = false } = {}) {
  return {
    ...designReviewActions(store, WorkflowError),
    async list({ cursor, limit = 100 } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 250 || (cursor !== undefined && typeof cursor !== 'string')) {
        throw new WorkflowError(400, '分页参数无效。');
      }
      const state = await store.read({ compact: true, activeOnly: true });
      const lastSeen = Object.values(state.workers ?? {}).sort().at(-1) ?? null;
      const before = cursor === undefined ? undefined : Object.hasOwn(state.runs, cursor) ? state.runs[cursor] :
        (state.hasHistory && await store.historyLookup({ runId: cursor }));
      if (cursor !== undefined && !before) throw new WorkflowError(400, '分页游标无效。');
      // The same keyset order is used in SQLite, Postgres and the active queue.
      const active = Object.values(state.runs).filter(run => !before || run.createdAt < before.createdAt ||
        run.createdAt === before.createdAt && run.id < before.id);
      const archived = state.hasHistory ? await store.historyPage(before, limit + 1) : [];
      const candidates = new Map([...archived, ...active].map(run => [run.id, run]));
      const sorted = [...candidates.values()].sort((a, b) => {
        if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
        return a.id === b.id ? 0 : a.id < b.id ? 1 : -1;
      });
      const page = sorted.slice(0, limit);
      return {
        runs: page.map(run => summary(run, state.workers)),
        ...(page.length < sorted.length && { nextCursor: page.at(-1).id }),
        stages: STAGES, stageGraph: STAGE_GRAPH,
        defaultModel: DEFAULT_MODEL, requiresAuth,
        worker: heartbeat(lastSeen),
      };
    },
    async get({ runId }) {
      const state = await store.read({ runId });
      return published(getRun(state, runId), state.workers);
    },
    async assess_requirements({ brief, platforms, market, scopeTopics, flowSelections, deriveWeb, mode = 'new', idea, productMarkdown, revision = 1, probes, referenceImages }) {
      if (!['new', 'incremental'].includes(mode) || !Array.isArray(platforms) || !platforms.length ||
        !platforms.every(p => ['web', 'mobile'].includes(p)) || (brief?.version !== 2 && !(brief === undefined && idea))) {
        throw new WorkflowError(400, '需求检查需要版本 2 的规格和目标平台。');
      }
      const run = { mode, platforms: [...new Set(platforms)], protocolVersion: CURRENT_PROTOCOL_VERSION,
        ...requestedMarket(market), ...requestedTopics(scopeTopics, mode) };
      if (idea !== undefined) run.idea = requiredText(idea, '项目想法', 12_000);
      if (deriveWeb !== undefined && (typeof deriveWeb !== 'boolean' || (deriveWeb && (!brief || !platforms.includes('web'))))) {
        throw new WorkflowError(400, '自动推导交互需要 Web 平台和版本 2 的规格。');
      }
      if (brief === undefined) {
        if (flowSelections !== undefined) throw new WorkflowError(400, '选择流程需要版本 2 的 brief。');
        const inventory = scopeProgress(run);
        const industry = industryCandidates(run);
        const examples = flowExamples(industry, [], run);
        return { ...(inventory ?? { version: 2, rows: [], questions: [], pending: 0 }),
          ...(industry.length && { industry }), ...(examples.length && { flowExamples: examples }),
          matched: Boolean(inventory), readyForReview: false, ledger: sourceLedger(run) };
      }
      if (productMarkdown !== undefined) requiredText(productMarkdown, '产品规格', MAX_PRODUCT_BYTES);
      try {
        const partial = mode === 'incremental';
        const prepared = flowSelections === undefined ? undefined : prepareFlowBrief(brief, run, flowSelections);
        if (prepared) brief = prepared.preparedBrief;
        const mapped = deriveWeb && prepareWebBrief(brief, productMarkdown, run);
        if (mapped) brief = mapped.preparedBrief;
        validateBriefData(brief, run, { draft: true, partial });
        const report = inspectRequirements(brief, run, { partial });
        const examples = flowExamples(report.industry, report.rows, run, brief);
        const unbound = briefUsesRuleChecks(brief) && report.industry?.some(item => item.status === 'missing');
        const review = !unbound && !report.questions.length && run.idea && productMarkdown && brief.assurance
          ? assessConfirmedSpec({ brief, productMarkdown, revision, probes, referenceImages }, run).review : undefined;
        return { ...requirementSummary(report), modulePlan: planModules(brief, run), questions: report.questions, requiresBaseline: partial,
          ...prepared, ...mapped,
          ...((report.industry || examples.length) && { flowExamples: examples }),
          readyForReview: !!review, ledger: review?.ledger ?? sourceLedger(run, productMarkdown),
          ...(review && { digest: review.digest, revision, bindings: review.bindings,
            scenarios: Object.fromEntries(report.rows.filter(row => row.scenarios).map(row => [row.id, row.scenarios])) }) };
      } catch (error) {
        throw new WorkflowError(400, error.message);
      }
    },
    async start({ requestId, ...params }) {
      const run = newRun(params);
      run.requirementsPolicy = 2;
      run.startRequest = requestRecord(requestId, { action: 'start', ...startContent(run) });
      record(run, 'queued', '运行已排队。');
      return enqueueRun(store, run);
    },
    async startFromSpec({ spec, requestId, expectedBaseCommit, ...params }) {
      const run = newRun({ ...params, idea: params.idea ?? params.title });
      let accepted, review, report;
      try {
        ({ accepted, review, report } = assessConfirmedSpec(spec, run));
        if (run.scopeTopics && accepted.brief.version !== 2) throw new Error('自定义清单需要版本 2 的结构化规格。');
        if (accepted.brief.version === 2) {
          if (!params.idea) throw new Error('版本 2 需要提供原始 idea。');
          if (!review) throw new Error('版本 2 需要补齐 brief.assurance 并预检。');
          if (briefUsesRuleChecks(accepted.brief)) requireIndustry(report.industry);
          if (spec.approvedDigest !== review.digest) throw new Error('请预检并确认当前版本，提交对应的 approvedDigest。');
        }
      } catch (error) {
        throw new WorkflowError(400, `规格校验失败：${error.message}`);
      }
      if (expectedBaseCommit !== undefined) {
        if (run.mode !== 'incremental' || typeof expectedBaseCommit !== 'string' ||
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(expectedBaseCommit)) {
          throw new WorkflowError(400, '增量基线须为已有仓库的完整 Git 提交 SHA。');
        }
        run.expectedBaseCommit = expectedBaseCommit.toLowerCase();
      }
      run.specRequest = requestRecord(requestId, {
        ...startContent(run), accepted, expectedBaseCommit: run.expectedBaseCommit,
      });
      run.pendingSpec = accepted;
      if (accepted.brief.version === 2) {
        run.requirementsPolicy = 2;
        run.requirements = requirementSummary(report);
      }
      run.specification = review ? receipt(review, 'chat') : {
        source: 'chat', revision: accepted.revision, acceptedAt: run.createdAt, digest: digest(accepted),
      };
      run.modulePlan = planModules(accepted.brief, run);
      advance(run, 'discovery');
      const summary = `已在聊天中确认规格第 ${accepted.revision} 版。`;
      Object.assign(run.stages.discovery, { status: 'succeeded', finishedAt: run.createdAt, summary });
      record(run, 'spec-accepted', summary, 'discovery');
      return enqueueRun(store, run);
    },
    async answer({ runId, answers, expectedRound }) {
      if (expectedRound !== undefined && (!Number.isSafeInteger(expectedRound) || expectedRound < 0)) {
        throw new WorkflowError(400, '澄清轮次须为非负整数。');
      }
      return store.transact(state => {
        const run = getRun(state, runId);
        if (run.status !== 'waiting' || run.currentStage !== 'discovery' || run.requirementsReview) throw new WorkflowError(409, '该运行当前没有等待回复的问题。');
        if (expectedRound !== undefined && expectedRound !== run.conversation.length) {
          throw new WorkflowError(409, '澄清问题已进入下一轮，请刷新后提交。');
        }
        if (!Array.isArray(answers) || answers.length !== run.questions.length) {
          throw new WorkflowError(400, '请逐一回答本轮问题。');
        }
        const normalized = new Map();
        for (const value of answers) {
          if (!value || typeof value.id !== 'string' ||
            !run.questions.some(question => question.id === value.id) || normalized.has(value.id)) {
            throw new WorkflowError(400, '问题编号无效或重复，请刷新后提交。');
          }
          normalized.set(value.id, requiredText(value.answer, '回答', 6000));
        }
        const submitted = run.questions.map(({ id }) => ({ id, answer: normalized.get(id) }));
        run.conversation.push({ questions: run.questions, answers: submitted });
        run.answers.push(...submitted);
        if (run.requirements?.scope && !run.requirements.rows.length) {
          const progress = scopeProgress(run);
          if (progress) Object.assign(run.requirements, { scope: progress.scope, pending: progress.pending });
        }
        run.questions = [];
        run.stages.discovery.status = 'pending';
        enqueue(run, ['discovery']);
        record(run, 'answered', '已提交本轮回答，继续澄清。', 'discovery');
        return published(run, state.workers);
      }, { runId });
    },
    async review_requirements({ runId, expectedDigest, decision, feedback, scopeItem }) {
      if (!['approve', 'revise'].includes(decision) || (decision === 'approve' && (feedback !== undefined || scopeItem !== undefined)) ||
        typeof expectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDigest)) {
        throw new WorkflowError(400, '规格确认请求无效。');
      }
      const notes = decision === 'revise' ? requiredText(feedback, '修改意见', 6000) : undefined;
      return store.transact(state => {
        const run = getRun(state, runId), review = run.requirementsReview;
        if (run.status !== 'waiting' || run.currentStage !== 'discovery' || !review || review.digest !== expectedDigest ||
          approvalDigest({ ...review, brief: run.requirementsDraft }, run) !== expectedDigest) {
          throw new WorkflowError(409, '该版规格已失效，请刷新后核对最新版本。');
        }
        const topic = scopeItem === undefined ? undefined :
          inventory(run, run.requirements?.scope?.profile)?.topics.find(t => t.id === scopeItem);
        if (scopeItem !== undefined && (!topic || !['included', 'excluded'].includes(scopeDirection(notes)))) {
          throw new WorkflowError(400, '请选择有效的范围项，并用“纳入”或“排除”开头写明新的决定。');
        }
        run.requirementsRevision = review.revision;
        if (decision === 'approve') {
          run.specification = receipt(review, 'workbench');
          run.approvedProduct = review.productMarkdown;
          delete run.previousBindings;
        } else {
          run.previousBindings = review.bindings;
          const id = topic?.questionId ?? 'revision-' + review.revision;
          const answers = [{ id, answer: notes }];
          const text = '第 ' + review.revision + ' 版规格修改意见' + (topic ? ' · ' + topic.question : '');
          run.conversation.push({ questions: [{ id, text }], answers, ...(topic && { revision: review.revision }) });
          run.answers.push(...answers);
        }
        delete run.requirementsReview;
        run.stages.discovery.status = 'pending';
        enqueue(run, ['discovery']);
        record(run, decision === 'approve' ? 'spec-accepted' : 'spec-revision',
          (decision === 'approve' ? '已确认' : '已要求修改') + '第 ' + review.revision + ' 版规格。', 'discovery');
        return published(run, state.workers);
      }, { runId });
    },
    async review_direction({ runId, expectedAttempt, choice }) {
      if (!Number.isSafeInteger(expectedAttempt) || expectedAttempt < 1 || !['A', 'B', 'C'].includes(choice)) {
        throw new WorkflowError(400, '视觉方向确认请求无效。');
      }
      return store.transact(state => {
        const run = getRun(state, runId);
        const review = run.directionReview;
        if (run.status !== 'waiting' || run.currentStage !== 'design' || review?.attempt !== expectedAttempt ||
            review.choice || !review.selectionDigest || review.selectionDigest !== run.webTasks?.selectionDigest) {
          throw new WorkflowError(409, '视觉方案已更新或已确认，请刷新后处理。');
        }
        const selected = review.candidates.find(candidate => candidate.id === choice);
        if (!selected?.eligible || !hasDirectionImages(run.artifacts, expectedAttempt, selected)) {
          throw new WorkflowError(409, '此方向未通过评审或缺少截图，请选择可用的方向。');
        }
        review.choice = choice;
        run.stages.design.status = 'pending';
        enqueue(run, ['design']);
        record(run, 'direction-approved', '已选择视觉方向 ' + choice + '，继续设计。', 'design');
        return published(run, state.workers);
      }, { runId });
    },
    async review_prototype({ runId, expectedAttempt, decision, feedback }) {
      if (!Number.isSafeInteger(expectedAttempt) || expectedAttempt < 1 || !['approve', 'revise'].includes(decision)
        || (decision === 'approve' && feedback !== undefined)) {
        throw new WorkflowError(400, '原型确认请求无效。');
      }
      const notes = decision === 'revise' ? requiredText(feedback, '视觉反馈', 6000) : undefined;
      return store.transact(state => {
        const run = getRun(state, runId);
        const review = run.prototypeReview;
        if (run.status !== 'waiting' || run.currentStage !== 'prototype' || review?.attempt !== expectedAttempt) {
          throw new WorkflowError(409, '原型版本已更新或已确认，请刷新后处理。');
        }
        const hasScreens = hasReviewScreens(run.artifacts, expectedAttempt);
        const { revisionCount, revisionLimit } = prototypeBudget(run);
        if (decision === 'revise' && revisionCount >= revisionLimit && hasScreens) {
          throw new WorkflowError(409, '已用完本次原型反馈机会，请确认最新版本。');
        }
        if (decision === 'approve' && !hasScreens) {
          throw new WorkflowError(409, '当前版本缺少可预览的页面截图，无法确认原型。');
        }
        const revised = decision === 'revise';
        if (revised) {
          run.prototypeReview = { ...review, feedback: notes, revisionUsed: true, revisionLimit,
            revisionCount: Math.min(revisionLimit, revisionCount + 1) };
        } else {
          run.prototypeReview = { attempt: expectedAttempt, approved: true, revisionUsed: review.revisionUsed,
            revisionCount, revisionLimit };
        }
        run.stages.prototype.status = revised ? 'pending' : 'succeeded';
        if (revised) enqueue(run, ['prototype']);
        else advance(run, 'prototype');
        record(run, revised ? 'prototype-feedback' : 'prototype-approved',
          revised ? '已提交原型反馈，等待精修。' : '已确认原型，继续冻结规格。', 'prototype');
        return published(run, state.workers);
      }, { runId });
    },
    async models({ runId, models, changes, expectedModels }) {
      const expected = expectedModels === undefined ? undefined : modelOverrides(expectedModels);
      if (expected ? models !== undefined : changes !== undefined) {
        throw new WorkflowError(400, '整体替换请传 models；按阶段编辑请传 changes 和 expectedModels。');
      }
      const desired = modelOverrides(expected ? changes : models);
      return store.transact(state => {
        const run = getRun(state, runId);
        if (TERMINAL.includes(run.status)) throw new WorkflowError(409, '此运行已经结束。');
        if (expected) {
          const merged = { ...run.models };
          for (const id of new Set([...Object.keys(expected), ...Object.keys(desired)])) {
            if (!isDeepStrictEqual(merged[id], expected[id]) && !isDeepStrictEqual(merged[id], desired[id])) {
              throw new WorkflowError(409, `阶段模型设置已有更新（${id}）。`);
            }
            if (desired[id]) merged[id] = desired[id];
            else delete merged[id];
          }
          run.models = merged;
        } else {
          run.models = desired;
        }
        record(run, 'models', '已保存模型设置，应用于尚未开始的执行。');
        return published(run, state.workers);
      }, { runId });
    },
    async retry({ runId, continueRepair = false, expectedVerifyAttempt }) {
      if (typeof continueRepair !== 'boolean' || ((continueRepair || expectedVerifyAttempt !== undefined) &&
        (!Number.isSafeInteger(expectedVerifyAttempt) || expectedVerifyAttempt < 1))) {
        throw new WorkflowError(400, '验收尝试编号须为正整数，继续修复时必须提交。');
      }
      return store.transact(state => {
        const run = getRun(state, runId);
        if (run.status !== 'failed') throw new WorkflowError(409, '只有暂停在失败阶段的运行可以继续。');
        const { next: verifyStage } = STAGE_GRAPH.onVerificationFailure;
        const verify = run.stages[verifyStage];
        if (expectedVerifyAttempt !== undefined &&
          (run.currentStage !== verifyStage || expectedVerifyAttempt !== verify?.attempt)) {
          throw new WorkflowError(409, '待处理的验收已变化，请刷新后选择下一步。');
        }
        if (continueRepair && !canExtendRepair(run)) {
          throw new WorkflowError(409, '仅在本次验收发现问题且修复额度已用完时可以追加修复。');
        }
        retryStages(run, continueRepair);
        const message = continueRepair ? '已追加 1 轮修复，将修复后重新验收。' : '将从最近的提交重新执行失败阶段。';
        record(run, 'retry', message, run.currentStage);
        return published(run, state.workers);
      }, { runId });
    },
    async cancel({ runId, expectedStatus }) {
      if (expectedStatus !== undefined && expectedStatus !== 'failed') throw new WorkflowError(400, '结束失败运行时请指定失败状态。');
      return store.transact(state => {
        const run = getRun(state, runId);
        if (TERMINAL.includes(run.status)) throw new WorkflowError(409, '此运行已经结束。');
        if (run.pendingDelivery) throw new WorkflowError(409, '已开始写入交付分支，无法取消本次交付。');
        if (expectedStatus && run.status !== expectedStatus) throw new WorkflowError(409, '运行状态已变化，请重新核对。');
        for (const stage of Object.values(run.stages)) {
          if (stage.status === 'running' || stage.status === 'waiting') stage.status = 'skipped';
        }
        run.status = 'cancelled';
        run.questions = [];
        delete run.pendingSpec;
        delete run.requirementsReview;
        delete run.requirementsDraft;
        delete run.approvedProduct;
        delete run.previousBindings;
        record(run, 'cancelled', '运行已取消。', run.currentStage);
        return published(run, state.workers);
      }, { runId });
    },
    async artifact({ runId, artifactId }) {
      const run = getRun(await store.read({ runId }), runId);
      const artifact = run.artifacts.find(({ id }) => id === artifactId);
      if (!artifact) throw new WorkflowError(404, '找不到该产物。');
      const stored = await store.getArtifact(runId, artifact.id);
      if (!stored) throw new WorkflowError(404, '产物文件不可用。');
      const bytes = Buffer.from(stored.bytes);
      const mediaType = stored.mime.split(';', 1)[0].trim().toLowerCase();
      const utf8 = mediaType.startsWith('text/') || mediaType === 'application/json';
      return {
        mime: stored.mime,
        filename: basename(artifact.path),
        encoding: utf8 ? 'utf8' : 'base64',
        content: bytes.toString(utf8 ? 'utf8' : 'base64'),
      };
    },
  };
}
