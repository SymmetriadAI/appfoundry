import { dependencyWaves } from './dependency-waves.mjs';

export const STAGES = [
  { id: 'discovery', label: '需求澄清', description: '确认受众、用户流程、故事与验收条件。' },
  { id: 'design', label: '设计系统', description: '根据受众确定视觉方向、组件规范与设计令牌。' },
  { id: 'screens', label: '页面规划', description: '将用户流程拆成页面、状态和平台差异。' },
  { id: 'prototype', label: '视觉原型', description: '渲染各视口原型，按设计生成品牌 Logo 与配图，检查可读性和动效。' },
  { id: 'contracts', label: '接口契约', description: '确定数据模型、OpenAPI 与开发用数据。' },
  { id: 'frontend', label: '前端实现', description: '在独立工作树实现 Web 或原生移动端。' },
  { id: 'backend', label: '后端实现', description: '在独立工作树实现服务、数据库与权限。' },
  { id: 'integration', label: '联调', description: '合并实现并验证前端与真实服务的连接。' },
  { id: 'verify', label: '端到端验证', description: '执行 lint、构建、类型检查及已登记的验收命令。' },
  { id: 'debug', label: '修复回归', description: '根据失败证据修复并重新执行验收。' },
  { id: 'delivery', label: '交付', description: '记录可交付提交、验证证据和部署步骤。' },
];

export const CURRENT_PROTOCOL_VERSION = 33;

export function usesModelVisuals(run) {
  return run.protocolVersion >= 19;
}

export function usesVisualSelection(run) {
  return run.protocolVersion >= 22 && run.mode === 'new' && run.platforms.includes('web');
}

export const usesWebTasks = run => run.protocolVersion >= 33 && run.platforms.includes('web') &&
  (run.mode === 'new' || (run.mode === 'incremental' && (Boolean(run.webBaseline) || run.webTasks?.continuation === true)));

export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
export const MODEL_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const DEFAULT_MODEL = {
  // CLI entry points load the project's .env after module initialization.
  get model() { return process.env.APPFOUNDRY_DEFAULT_MODEL || 'gpt-6.2-sol'; },
  effort: 'xhigh',
};

// First impressions should describe the picture without extended inference.
// Keep the requested model and preserve any lower effort selected by the operator.
export function modelForPass(run, pass, model) {
  if (!(run.protocolVersion >= 34 && run.platforms.includes('web'))) return model;
  const limit = pass === 'visual-glance' ? 'low' : pass === 'visual-focus' ? 'medium' : undefined;
  return limit && MODEL_EFFORTS.indexOf(model?.effort ?? DEFAULT_MODEL.effort) > MODEL_EFFORTS.indexOf(limit)
    ? { ...model, effort: limit } : model;
}
export const STAGE_IDS = STAGES.map(({ id }) => id);

const prerequisites = {
  discovery: [],
  design: ['discovery'],
  screens: ['design'],
  prototype: ['screens'],
  contracts: ['prototype'],
  frontend: ['contracts'],
  backend: ['contracts'],
  integration: ['frontend', 'backend'],
  verify: ['integration'],
  delivery: ['verify'],
};

export const STAGE_GRAPH = {
  version: 1,
  stages: Object.entries(prerequisites).map(([id, requires]) => ({
    id, requires, ...(id === 'delivery' && { gate: 'verification-passed' }),
  })),
  onVerificationFailure: { stage: 'debug', next: 'verify' },
};

export function executionGraph(run, ownership) {
  if (!usesWebTasks(run) || ownership.backend.length) return STAGE_GRAPH;
  // A local-only project has one implementation commit. Integration starts
  // from that checkpoint and must never wait for a fictitious second branch.
  return { ...STAGE_GRAPH, stages: STAGE_GRAPH.stages.filter(node => node.id !== 'backend')
    .map(node => node.id === 'integration' ? { ...node, requires: ['frontend'] } : node) };
}

export function stageGroups(graph = STAGE_GRAPH) {
  return dependencyWaves(graph.stages);
}
