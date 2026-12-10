export const STAGES = [
  { id: 'discovery', label: '需求澄清', description: '确认受众、用户流程、故事与验收条件。' },
  { id: 'design', label: '设计系统', description: '根据受众确定视觉方向、组件规范与设计令牌。' },
  { id: 'screens', label: '页面规划', description: '将用户流程拆成页面、状态和平台差异。' },
  { id: 'prototype', label: '视觉原型', description: '渲染逐页原型，并为适用项目用生图工具生成透明品牌 Logo。' },
  { id: 'contracts', label: '接口契约', description: '确定数据模型、OpenAPI 与开发用数据。' },
  { id: 'frontend', label: '前端实现', description: '在独立工作树实现 Web 或原生移动端。' },
  { id: 'backend', label: '后端实现', description: '在独立工作树实现服务、数据库与权限。' },
  { id: 'integration', label: '联调', description: '合并实现并验证前端与真实服务的连接。' },
  { id: 'verify', label: '端到端验证', description: '执行 lint、构建、类型检查及已登记的验收命令。' },
  { id: 'debug', label: '修复回归', description: '根据失败证据修复并重新执行验收。' },
  { id: 'delivery', label: '交付', description: '记录可交付提交、验证证据和部署步骤。' },
];

export const DEFAULT_MODEL = { model: 'gpt-6.2-sol', effort: 'xhigh' };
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

export function stageGroups() {
  const groups = [];
  const completed = new Set();
  let pending = STAGE_GRAPH.stages;
  while (pending.length) {
    const next = pending.filter(node => node.requires.every(id => completed.has(id)));
    if (!next.length) throw new Error('AppFoundry stage dependencies contain a cycle or unknown stage.');
    groups.push(next.map(({ id }) => id));
    for (const { id } of next) completed.add(id);
    pending = pending.filter(({ id }) => !completed.has(id));
  }
  return groups;
}
