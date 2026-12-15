import {
  checkBearer,
  ControlError,
  dispatchControl,
  MAX_CONTROL_BYTES,
  presentControlError,
} from '../lib/control.mjs';
import { createController } from '../lib/engine.mjs';
import { safeDiagnostic } from '../lib/codex.mjs';
import { createStore } from '../lib/store.mjs';

let controller;

function json(body, status, headers) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

async function parseRequest(request) {
  if (!/^application\/json(?:\s*;.*)?$/i.test(request.headers.get('Content-Type') || '')) {
    throw new ControlError(415, '请发送 JSON 请求。');
  }
  if (!request.body) throw new ControlError(400, '缺少请求内容。');
  const parts = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > MAX_CONTROL_BYTES) throw new ControlError(413, '请求内容过大。');
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts, size).toString('utf8'));
  } catch {
    throw new ControlError(400, '请求内容不是有效 JSON。');
  }
}

export async function POST(request) {
  const token = process.env.APPFOUNDRY_TOKEN;
  if (!token || !process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
    return json({ ok: false, error: '控制服务尚未配置。' }, 503);
  }
  if (!checkBearer(request.headers.get('Authorization'), token)) {
    return json({ ok: false, error: '请输入有效的控制台访问令牌。' }, 401, {
      'WWW-Authenticate': 'Bearer realm="AppFoundry"',
    });
  }

  try {
    const payload = await parseRequest(request);
    controller ??= createController(createStore(), { requiresAuth: true });
    const data = await dispatchControl(controller, payload);
    let response = JSON.stringify({ ok: true, data });
    if (payload.action === 'artifact' && data.encoding === 'utf8' && Buffer.byteLength(response) > 4_300_000) {
      response = JSON.stringify({ ok: true, data: { ...data, encoding: 'base64', content: Buffer.from(data.content).toString('base64') } });
    }
    if (Buffer.byteLength(response) > 4_300_000) {
      throw new ControlError(413, '返回内容超过托管控制台上限。');
    }
    return new Response(response, {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    const { status, body } = presentControlError(error);
    if (status >= 500) console.error('AppFoundry control request failed:', safeDiagnostic(error.message));
    return json(body, status);
  }
}
