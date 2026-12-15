import { createHash, timingSafeEqual } from 'node:crypto';
import { WorkflowError } from './engine.mjs';

const RUN_ACTIONS = new Set(['get', 'answer', 'review_requirements', 'review_direction', 'review_prototype', 'models', 'retry', 'cancel', 'artifact']);
const GENERAL_ACTIONS = new Set(['design_reviews', 'review_design', 'list', 'start', 'assess_requirements']);

export const MAX_CONTROL_BYTES = 1024 * 1024;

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
  if (action === 'start_from_spec') return controller.startFromSpec(params);
  if (!GENERAL_ACTIONS.has(action) && !RUN_ACTIONS.has(action)) {
    throw new ControlError(400, '未知操作。');
  }
  if (RUN_ACTIONS.has(action) && typeof params.runId !== 'string') {
    throw new ControlError(400, '缺少运行编号。');
  }
  return controller[action](params);
}
