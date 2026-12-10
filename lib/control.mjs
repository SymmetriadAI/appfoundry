import { createHash, timingSafeEqual } from 'node:crypto';
import { WorkflowError } from './engine.mjs';

const RUN_ACTIONS = new Set(['get', 'answer', 'models', 'retry', 'cancel', 'artifact']);
const GENERAL_ACTIONS = new Set(['list', 'start']);

export const MAX_CONTROL_BYTES = 96 * 1024;

export class ControlError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function checkBearer(header, token) {
  if (typeof token !== 'string' || !token || typeof header !== 'string') return false;
  const authorization = /^Bearer[ \t]+(\S+)$/i.exec(header);
  if (!authorization) return false;
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(authorization[1]), digest(token));
}

export function presentControlError(error) {
  if (error instanceof ControlError || error instanceof WorkflowError) {
    return { status: error.status, body: { ok: false, error: error.message } };
  }
  return { status: 500, body: { ok: false, error: '控制服务暂时不可用。' } };
}

export function dispatchControl(controller, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ControlError(400, '请求必须为 JSON 对象。');
  }
  const { action, ...params } = payload;
  if (action === 'search_references' || action === 'reference_image') {
    return import('./reference-read-api.mjs').then(api => api.readReference(action, params));
  }
  if (action === 'start_from_spec') return controller.startFromSpec(params);
  if (!GENERAL_ACTIONS.has(action) && !RUN_ACTIONS.has(action)) {
    throw new ControlError(400, '未知操作。');
  }
  if (RUN_ACTIONS.has(action) && typeof params.runId !== 'string') {
    throw new ControlError(400, '缺少运行编号。');
  }
  return action === 'list' ? controller.list() : controller[action](params);
}
