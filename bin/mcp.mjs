import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { safeDiagnostic } from '../lib/codex.mjs';
import { MODEL_ID, MODEL_EFFORTS, STAGE_IDS } from '../lib/catalog.mjs';
import { createController, WorkflowError } from '../lib/engine.mjs';
import { runWorker, settings } from '../lib/runtime.mjs';
import { featureSchema, removedFeatureSchema, requirementsGuide } from '../lib/requirements.mjs';
import { scopeSchema, scopeGuide, scopeTopicsSchema } from '../lib/domain-scope.mjs';
import { discoveryModules, markets } from '../lib/product-modules.mjs';
import { assuranceGuide, assuranceSchema } from '../lib/assurance.mjs';
import { MAX_PRODUCT_BYTES } from '../lib/confirmed-spec.mjs';
import { flowSelectionsSchema } from '../lib/user-flows.mjs';

const config = settings();
const controller = createController(config.store, { requiresAuth: Boolean(config.token) });
const server = new McpServer({ name: 'appfoundry', version: '0.1.0' });
const runId = z.uuid();
const model = z.object({
  model: z.string().regex(MODEL_ID),
  effort: z.enum(MODEL_EFFORTS),
});
const models = z.partialRecord(z.enum(STAGE_IDS), model);
const platform = z.enum(['web', 'mobile']);
const idea = z.string().min(1).max(12_000);
const market = z.enum(markets).optional().describe('产品受众。auto 根据需求识别，tob 企业，toc 消费者，mixed 混合。预检和启动需一致。');
const startInput = {
  market,
  scopeTopics: scopeTopicsSchema.optional().describe('新项目自定义领域清单。每项包含 id、label 与独立复核条件 challenge。替代内置清单，预检和启动必须使用同一份。'),
  title: z.string().min(1).max(100),
  mode: z.enum(['new', 'incremental']).optional(),
  platforms: z.array(platform).min(1).max(2),
  repoPath: z.string().max(2048).optional().describe('增量模式下工作器机器上的 Git 仓库绝对路径'),
  models: models.optional(), maxRepairs: z.number().int().min(0).max(8).optional(),
  reviewGates: z.array(z.enum(['direction', 'prototype'])).max(2).optional().describe('新 Web 项目有静态候选时，direction 在编写设计前等待选定方向。prototype 在原型截图完成后等待确认。'),
  requestId: z.uuid().optional().describe('本次启动的 UUID。重试相同请求时复用此编号。'),
};
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const probes = z.array(z.strictObject({
  source: z.string(), feature: z.string(), steps: z.array(z.string()), expected: z.string(),
})).max(512).optional();
const brief = z.object({
  version: z.union([z.literal(2), z.literal(1)]).describe('功能级规格使用版本 2。'),
  assurance: assuranceSchema.optional().describe(assuranceGuide),
  scope: scopeSchema.optional().describe(scopeGuide),
  audiences: z.array(z.object({
    market: z.enum(['tob', 'toc']).optional(),
    id: slug,
    name: z.string().min(1),
    needs: z.array(z.string().min(1)).min(1),
  })),
  flows: z.array(z.object({
    id: slug,
    platform,
    audienceId: slug,
    trigger: z.string().min(1),
    steps: z.array(z.string().min(1)).min(1),
    success: z.string().min(1),
    edgeCases: z.array(z.string().min(1)),
    features: z.array(featureSchema).min(1).optional().describe(requirementsGuide + ' ' + discoveryModules),
    removedFeatures: z.array(removedFeatureSchema).optional(),
  })),
  changedFlowIds: z.array(slug).optional().describe('增量模式列出受影响的流程 ID。可只提交这些流程，沿用既有关联的受众及其余流程。'),
});

function tool(name, description, inputSchema, invoke, readOnlyHint = false) {
  server.registerTool(`appfoundry_${name}`, {
    description, inputSchema: name === 'start' || name === 'start_from_spec' ? z.strictObject(inputSchema) : inputSchema,
    annotations: { readOnlyHint, destructiveHint: name === 'cancel', openWorldHint: false },
  }, async input => {
    try {
      const data = await invoke(input);
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
    } catch (error) {
      if (!(error instanceof WorkflowError)) console.error(safeDiagnostic(error.message));
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof WorkflowError ? error.message : 'AppFoundry 控制服务暂时不可用。' }],
      };
    }
  });
}

tool('assess_requirements', '传 idea 和 platforms 可在写 PRD 前查询领域清单与问题。matched 只指预置领域清单，另看 industry 中分受众的行业风险及 flowExamples 中可复用的用户流程。流程 matched 仅表示已建模，不代表测试通过。含 module 的流程仅作可选参考，按受众复用已有测试。每个适用的行业规则在 assurance.industry 关联相关功能的多步历史及可观测业务事实，或说明排除原因。版本 2 再传完整用户原话及补充回答 idea、productMarkdown、revision 和 brief，取得 ledger 和 questions。补齐 scope、入口和 assurance 后复查，readyForReview 为真时展示规格、例外和排除项给用户确认。增量仍须合并基线检查。只读。', {
  market, scopeTopics: startInput.scopeTopics, platforms: z.array(platform).min(1).max(2), mode: z.enum(['new', 'incremental']).optional(), brief: brief.optional(),
  deriveWeb: z.boolean().optional().describe('Web 草稿传 true，按 PRD 和功能预期推导控件及路径。核对 webMapping 来源和 decisionTables 组合缺口。多个选项改变同一金额时追问能否并选、组合价和取消结果。独立选项可用有来源的 decisionTable 或在 PRODUCT.md 以费用决策表「费用明细」和 Markdown 表格声明，列头如 [ ] 包装、CNY 合计、可选 CNY 包装费。逐项追问 questions，重新预检后用 preparedBrief 与同次 digest 提交。'),
  flowSelections: flowSelectionsSchema.optional().describe('仅选择符合产品约定的模块候选，每项 {feature,id} 分别对应功能 ID 和 flowExamples 的流程 ID。返回 preparedBrief 和 selectedFlows。展示新增历史和结果，确认后用 preparedBrief 作为 start_from_spec 的 spec.brief，并传同次预检的 digest。'),
  idea: idea.optional(), probes, productMarkdown: z.string().min(1).max(MAX_PRODUCT_BYTES).optional(), revision: z.number().int().positive().optional(),
}, controller.assess_requirements, true);
tool('start', '由后台澄清需求的入口。适合用户只想提交初步想法、由工作器生成问题的情况。若用户希望在当前聊天中澄清，先和用户对话并确认规格，再使用 appfoundry_start_from_spec。', {
  ...startInput, idea,
}, controller.start);
tool('start_from_spec', '在当前聊天中主动和用户澄清目标受众、核心流程、范围与验收标准。新建或改动的网页默认提供简体中文和 English 切换。展示整理后的规格，等用户明确说按这版开跑或确认开始生成后，再调用本工具提交已确认的规格。工作器保存规格后开始设计并生成独立原型。增量模式先读取已有仓库和相关规格，可提交受影响流程及新增受众，若已读取源仓库 HEAD 则一并提供该提交。', {
  ...startInput,
  idea: idea.optional(),
  spec: z.object({
    approvedDigest: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('版本 2 必填，提交用户明确确认的 assess_requirements.digest。必须同时传相同的 idea、正文、修订号和 brief。'),
    revision: z.number().int().positive().optional().describe('聊天中确认的规格稿版本，省略时为 1'),
    productMarkdown: z.string().min(1).max(MAX_PRODUCT_BYTES).describe('用户已确认的产品 Markdown，包含目标、范围和验收标准'),
    brief, probes,
  }),
  expectedBaseCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i).optional()
    .describe('增量模式下确认规格时读取的源仓库 HEAD 完整提交 SHA'),
}, input => controller.startFromSpec(input));
tool('list', '列出运行、阶段目录、默认模型及工作器状态。使用 nextCursor 继续。', { cursor: z.uuid().optional(), limit: z.number().int().min(1).max(250).optional() }, controller.list, true);
tool('status', '查看一次运行的当前状态、待回答问题、阶段日志与产物目录。等待回答时会返回该轮的 expectedRound。', { runId }, async input => {
  const run = await controller.get(input);
  return run.status === 'waiting' && run.currentStage === 'discovery' && !run.requirementsReview ? { ...run, expectedRound: run.conversation.length } : run;
}, true);
tool('answer', '提交当前需求澄清轮全部问题的用户回答。轮次冲突时，重新读取问题并核对用户回答。', {
  runId,
  expectedRound: z.number().int().min(0).describe('使用展示这轮问题时 appfoundry_status 返回的 expectedRound。'),
  answers: z.array(z.object({ id: z.string().min(1), answer: z.string().min(1).max(6000) })).min(1).max(15),
}, controller.answer);
tool('review_requirements', '仅在 requirementsReview 存在时使用。展示当前规格、来源、决策和排除项，等用户明确确认该版或提出修改后按其决定提交。', {
  runId, expectedDigest: z.string().regex(/^[a-f0-9]{64}$/),
  scopeItem: z.string().min(1).max(48).optional().describe('仅在 revise 时指定要改判的领域项 id。反馈以纳入或排除开头，写明新的范围和理由。'),
  decision: z.enum(['approve', 'revise']), feedback: z.string().min(1).max(6000).optional(),
}, controller.review_requirements);
tool('review_direction', '展示 directionReview.candidates 的桌面与窄屏截图，按用户明确选择提交一个可用方向。', {
  runId, expectedAttempt: z.number().int().positive(), choice: z.enum(['A', 'B', 'C']),
}, controller.review_direction);
tool('review_prototype', '处理等待确认的原型。先查看 prototypeReview.attempt、revisionCount、revisionLimit 和最新截图，再按用户明确决定确认或提交本轮反馈。', {
  runId,
  expectedAttempt: z.number().int().positive(),
  decision: z.enum(['approve', 'revise']),
  feedback: z.string().min(1).max(6000).optional(),
}, controller.review_prototype);
tool('models', '按阶段更新模型设置。传 expectedModels 时校验并合并涉及的阶段，省略时整体替换。', {
  runId, models,
  expectedModels: models.optional().describe('仅包含要修改阶段的原覆盖值。首次设置用空对象，删除覆盖时从 models 省略该阶段。'),
}, ({ runId, models, expectedModels }) => controller.models(expectedModels
  ? { runId, changes: models, expectedModels } : { runId, models }));
tool('retry', '从已有检查点重新执行失败阶段。验收发现阻塞且修复额度用完时，可显式追加一轮修复，然后重新验收。', {
  runId,
  continueRepair: z.boolean().optional().describe('设为 true 时追加一轮修复'),
  expectedVerifyAttempt: z.number().int().positive().optional().describe('追加修复时必填。复验时可传入，限定只重跑 status 返回的 stages.verify.attempt。'),
}, controller.retry);
tool('cancel', '取消尚未结束的运行。详情显示 finalizingDelivery 时，工作器已开始写入交付分支，此时取消返回冲突。', { runId, expectedStatus: z.literal('failed').optional() }, controller.cancel);
tool('artifact', '读取阶段产物。二进制产物可在控制台预览。', { runId, artifactId: z.uuid() }, async input => {
  const artifact = await controller.artifact(input);
  if (artifact.encoding === 'base64') return { filename: artifact.filename, mime: artifact.mime, availableInConsole: true };
  return { ...artifact, content: artifact.content.slice(0, 60_000), truncated: artifact.content.length > 60_000, totalCharacters: artifact.content.length };
}, true);

const abort = new AbortController();
const transport = new StdioServerTransport();
server.server.onclose = () => abort.abort();
for (const name of ['SIGINT', 'SIGTERM']) {
  process.once(name, () => { abort.abort(); void server.close(); });
}
await server.connect(transport);
if (process.env.APPFOUNDRY_MCP_WORKER !== '0') {
  await runWorker(config, abort.signal);
}
