import { createHash, randomUUID } from 'node:crypto';
import { basename, isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_MODEL, STAGE_GRAPH, STAGE_IDS, STAGES } from './catalog.mjs';
import { normalizeConfirmedSpec } from './confirmed-spec.mjs';

export const LEASE_MS = 45_000;
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const MAX_EVENTS = 250;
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
      typeof value.model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(value.model) ||
      !EFFORTS.includes(value.effort)) {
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
  const { lease, next, workerId, parallelCommits, verifyBase, pendingSpec, pendingDelivery, startRequest, specRequest, expectedBaseCommit, ...visible } = run;
  return { ...visible, ...(pendingDelivery && { finalizingDelivery: true }), ...assignedWorker(run, workers) };
}

export function record(run, type, message, stage, now = new Date().toISOString()) {
  run.events.push({ id: randomUUID(), at: now, type, message: String(message).slice(0, 2400), ...(stage && { stage }) });
  if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
  run.updatedAt = now;
}

function summary(run, workers) {
  const { id, title, mode, platforms, status, createdAt, updatedAt, currentStage, repoPath } = run;
  return { id, title, mode, platforms, status, createdAt, updatedAt, currentStage, repoPath, ...assignedWorker(run, workers) };
}

function digest(input) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function startContent({ title, idea, mode, platforms, repoPath, models, maxRepairs }) {
  return {
    title, idea, mode, platforms: [...platforms].sort(), repoPath,
    models: Object.fromEntries(Object.entries(models).sort(([a], [b]) => a.localeCompare(b))),
    maxRepairs,
  };
}

function requestRecord(id, content) {
  if (id === undefined) return undefined;
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    throw new WorkflowError(400, '请求编号须为 UUID。');
  }
  return { id: id.toLowerCase(), digest: digest(content) };
}

function enqueueRun(store, run) {
  const request = run.startRequest ?? run.specRequest;
  return store.transact(state => {
    if (request) {
      const previous = Object.values(state.runs).find(item => (item.startRequest ?? item.specRequest)?.id === request.id);
      if (previous) {
        if ((previous.startRequest ?? previous.specRequest).digest !== request.digest) {
          throw new WorkflowError(409, '此请求编号已用于另一份运行请求。');
        }
        return published(previous, state.workers);
      }
    }
    state.runs[run.id] = run;
    return published(run, state.workers);
  });
}

function newRun({ title, idea, mode = 'new', platforms, repoPath, models = {}, maxRepairs = 3 }) {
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
  const now = new Date().toISOString();
  return {
    id: randomUUID(), title, idea, mode, platforms: [...new Set(platforms)],
    repoPath: mode === 'incremental' ? repoPath : null, workspace: null, baseCommit: null,
    deliveryCommit: null, checkpoint: null, protocolVersion: 8,
    status: 'queued', currentStage: 'discovery', next: ['discovery'],
    stages: Object.fromEntries(STAGE_IDS.map(id => [id, { status: 'pending', attempt: 0 }])),
    models: modelOverrides(models), createdAt: now, updatedAt: now,
    questions: [], conversation: [], answers: [], artifacts: [], events: [],
    repairCount: 0, maxRepairs, verification: null, error: null,
  };
}

export function createController(store, { requiresAuth = false } = {}) {
  return {
    async list() {
      const state = await store.read();
      const lastSeen = Object.values(state.workers ?? {}).sort().at(-1) ?? null;
      return {
        runs: Object.values(state.runs).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(run => summary(run, state.workers)),
        stages: STAGES, stageGraph: STAGE_GRAPH,
        defaultModel: DEFAULT_MODEL, requiresAuth,
        worker: heartbeat(lastSeen),
      };
    },
    async get({ runId }) {
      const state = await store.read();
      return published(getRun(state, runId), state.workers);
    },
    async start({ requestId, ...params }) {
      const run = newRun(params);
      run.startRequest = requestRecord(requestId, { action: 'start', ...startContent(run) });
      record(run, 'queued', '运行已排队。');
      return enqueueRun(store, run);
    },
    async startFromSpec({ spec, requestId, expectedBaseCommit, ...params }) {
      const run = newRun({ ...params, idea: params.idea ?? params.title });
      let accepted;
      try {
        accepted = normalizeConfirmedSpec(spec, run);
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
      run.specification = {
        source: 'chat', revision: accepted.revision, acceptedAt: run.createdAt, digest: digest(accepted),
      };
      run.currentStage = 'design';
      run.next = ['design'];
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
        if (run.status !== 'waiting') throw new WorkflowError(409, '该运行当前没有等待回复的问题。');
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
        run.questions = [];
        run.stages.discovery.status = 'pending';
        run.status = 'queued';
        record(run, 'answered', '已提交本轮回答，继续澄清。', 'discovery');
        return published(run, state.workers);
      });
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
      });
    },
    async retry({ runId, continueRepair = false, expectedVerifyAttempt }) {
      if (typeof continueRepair !== 'boolean' || ((continueRepair || expectedVerifyAttempt !== undefined) &&
        (!Number.isSafeInteger(expectedVerifyAttempt) || expectedVerifyAttempt < 1))) {
        throw new WorkflowError(400, '验收尝试编号须为正整数，继续修复时必须提交。');
      }
      return store.transact(state => {
        const run = getRun(state, runId);
        if (run.status !== 'failed') throw new WorkflowError(409, '只有暂停在失败阶段的运行可以继续。');
        const { stage: repairStage, next: verifyStage } = STAGE_GRAPH.onVerificationFailure;
        const verify = run.stages[verifyStage];
        if (expectedVerifyAttempt !== undefined &&
          (run.currentStage !== verifyStage || expectedVerifyAttempt !== verify?.attempt)) {
          throw new WorkflowError(409, '待处理的验收已变化，请刷新后选择下一步。');
        }
        if (continueRepair) {
          const report = run.verification;
          const reportTime = Date.parse(report?.at ?? report?.recordedAt ?? '');
          const startedAt = Date.parse(verify.startedAt ?? '');
          const staleReport = report?.stageAttempt === undefined
            ? reportTime < startedAt : report.stageAttempt !== verify.attempt;
          if (verify.status !== 'failed' || report?.passed !== false ||
            report.infrastructure || staleReport || !Number.isSafeInteger(run.maxRepairs) ||
            !Number.isSafeInteger(run.repairCount + 1) || run.repairCount < run.maxRepairs) {
            throw new WorkflowError(409, '仅在本次验收发现问题且修复额度已用完时可以追加修复。');
          }
          run.maxRepairs = run.repairCount + 1;
          run.stages[repairStage].status = 'pending';
          run.next = [repairStage];
          run.currentStage = repairStage;
        }
        for (const id of run.next) {
          if (run.stages[id].status === 'failed') run.stages[id].status = 'pending';
        }
        run.status = 'queued';
        run.error = null;
        const message = continueRepair ? '已追加 1 轮修复，将修复后重新验收。' : '将从最近的提交重新执行失败阶段。';
        record(run, 'retry', message, run.currentStage);
        return published(run, state.workers);
      });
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
        record(run, 'cancelled', '运行已取消。', run.currentStage);
        return published(run, state.workers);
      });
    },
    async artifact({ runId, artifactId }) {
      const run = getRun(await store.read(), runId);
      const artifact = run.artifacts.find(({ id }) => id === artifactId);
      if (!artifact) throw new WorkflowError(404, '找不到该产物。');
      const stored = await store.getArtifact(runId, artifact.id);
      if (!stored) throw new WorkflowError(404, '产物文件不可用。');
      const bytes = Buffer.from(stored.bytes);
      const utf8 = stored.mime.startsWith('text/') || stored.mime === 'application/json';
      return {
        mime: stored.mime,
        filename: basename(artifact.path),
        encoding: utf8 ? 'utf8' : 'base64',
        content: bytes.toString(utf8 ? 'utf8' : 'base64'),
      };
    },
  };
}
