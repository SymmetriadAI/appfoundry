import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { STAGE_IDS } from '../lib/catalog.mjs';
import { createController, WorkflowError } from '../lib/engine.mjs';
import { runWorker, settings } from '../lib/runtime.mjs';

const config = settings();
const controller = createController(config.store);
const server = new McpServer({ name: 'appfoundry', version: '0.1.0' });
const runId = z.uuid();
const model = z.object({
  model: z.string().min(1).max(100),
  effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
});
const models = z.partialRecord(z.enum(STAGE_IDS), model);
const platform = z.enum(['web', 'mobile']);
const idea = z.string().min(1).max(12_000);
const startInput = {
  title: z.string().min(1).max(100),
  mode: z.enum(['new', 'incremental']).optional(),
  platforms: z.array(platform).min(1).max(2),
  repoPath: z.string().max(2048).optional().describe('增量模式下工作器机器上的 Git 仓库绝对路径'),
  models: models.optional(), maxRepairs: z.number().int().min(0).max(8).optional(),
  requestId: z.uuid().optional().describe('本次启动的 UUID。重试相同请求时复用此编号。'),
};
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const brief = z.object({
  version: z.literal(1),
  audiences: z.array(z.object({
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
  })),
  changedFlowIds: z.array(slug).optional().describe('增量模式列出受影响的流程 ID。可只提交这些流程，沿用既有关联的受众及其余流程。'),
});

function tool(name, description, inputSchema, invoke, readOnlyHint = false) {
  server.registerTool(`appfoundry_${name}`, {
    description, inputSchema,
    annotations: { readOnlyHint, destructiveHint: name === 'cancel', openWorldHint: false },
  }, async input => {
    try {
      const data = await invoke(input);
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof WorkflowError ? error.message : 'AppFoundry 控制服务暂时不可用。' }],
      };
    }
  });
}

tool('search_references', '从本地设计库离线检索已预处理的 Landing Page 参考。返回实际视图、来源及设计卡。', {
  query:z.string().max(600),limit:z.number().int().min(1).max(12).default(5),paired:z.boolean().optional(),story:z.boolean().optional().describe('只返回有逐区块分析的案例'),
}, async ({query,limit,paired,story})=>{
  const {findReferences}=await import('../lib/reference-retrieval.mjs');
  return {references:findReferences(query,{limit,paired,story})};
}, true);

tool('start', '由后台澄清需求的入口。适合用户只想提交初步想法、由工作器生成问题的情况。若用户希望在当前聊天中澄清，先和用户对话并确认规格，再使用 appfoundry_start_from_spec。', {
  ...startInput, idea,
}, controller.start);
tool('start_from_spec', '在当前聊天中主动和用户澄清目标受众、核心流程、范围与验收标准。对新建或改动的网页，将默认的简体中文和 English 切换纳入规格与浏览器验收。展示整理后的规格，等用户明确说按这版开跑或确认开始生成后，再调用本工具提交已确认的规格。工作器保存规格并从设计阶段开始。增量模式先读取已有仓库和相关规格，可提交受影响流程及新增受众，若已读取源仓库 HEAD 则一并提供该提交。', {
  ...startInput,
  idea: idea.optional(),
  spec: z.object({
    revision: z.number().int().positive().optional().describe('聊天中确认的规格稿版本，省略时为 1'),
    productMarkdown: z.string().min(1).max(40 * 1024).describe('用户已确认的产品 Markdown，包含目标、范围和验收标准'),
    brief,
  }),
  expectedBaseCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i).optional()
    .describe('增量模式下确认规格时读取的源仓库 HEAD 完整提交 SHA'),
}, input => controller.startFromSpec(input));
tool('list', '列出运行、阶段目录、默认模型及工作器状态。', {}, controller.list, true);
tool('status', '查看一次运行的当前状态、待回答问题、阶段日志与产物目录。等待回答时会返回该轮的 expectedRound。', { runId }, async input => {
  const run = await controller.get(input);
  return run.status === 'waiting' ? { ...run, expectedRound: run.conversation.length } : run;
}, true);
tool('answer', '提交当前需求澄清轮全部问题的用户回答。轮次冲突时，重新读取问题并核对用户回答。', {
  runId,
  expectedRound: z.number().int().min(0).describe('使用展示这轮问题时 appfoundry_status 返回的 expectedRound。'),
  answers: z.array(z.object({ id: z.string().min(1), answer: z.string().min(1).max(6000) })).min(1).max(15),
}, controller.answer);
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
  return { ...artifact, content: artifact.content.slice(0, 60_000) };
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
