import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { checkBearer, ControlError, dispatchControl, MAX_CONTROL_BYTES, presentControlError } from '../lib/control.mjs';
import { safeDiagnostic } from '../lib/codex.mjs';
import { createController } from '../lib/engine.mjs';
import { projectRoot, runWorker, settings } from '../lib/runtime.mjs';
import { inside } from '../lib/workspace.mjs';

const config = settings();
if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
  throw new Error('APPFOUNDRY_PORT must be an integer from 1 to 65535.');
}
if (process.env.APPFOUNDRY_CODEX_NETWORK === '1' && !config.token) throw new Error('启用联网工作器时请设置 APPFOUNDRY_TOKEN。');
const controller = createController(config.store, { requiresAuth: Boolean(config.token) });
const hostnames = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`]);
if (config.port === 80) for (const name of ['127.0.0.1', 'localhost']) hostnames.add(name);
const origins = new Set([...hostnames].map(host => `http://${host}`));
const webRoot = join(await realpath(projectRoot), 'dist', 'web');
const builtRoot = await realpath(webRoot).catch(error => {
  if (error.code === 'ENOENT') {
    throw new Error('找不到 dist/web 构建目录。请先运行 npm run build。', { cause: error });
  }
  throw error;
});
if (builtRoot !== webRoot || !(await stat(webRoot)).isDirectory()) {
  throw new Error('dist/web 必须是项目内的实际构建目录。');
}
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
const security = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};
const htmlPolicy = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:";

function json(response, status, payload) {
  response.writeHead(status, { ...security, 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function readPayload(request) {
  if (!/^application\/json\s*(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new ControlError(415, '操作请求需要 application/json。');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.byteLength;
    if (bytes > MAX_CONTROL_BYTES) {
      request.resume();
      throw new ControlError(413, '请求内容超过大小上限。');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ControlError(400, '请求包含无效 JSON。');
  }
}

async function serveStatic(path, request, response) {
  try {
    const filename = path === '/' ? 'index.html' : decodeURIComponent(path).slice(1);
    const extension = extname(filename);
    const type = types[extension];
    const staticPath = resolve(webRoot, filename);
    if (!type || filename.includes('\0') || !inside(webRoot, staticPath)) {
      throw new ControlError(404, '找不到页面。');
    }
    const real = await realpath(staticPath);
    if (!inside(webRoot, real) || extname(real) !== extension) throw new ControlError(404, '找不到页面。');
    const file = await stat(real);
    if (!file.isFile()) throw new ControlError(404, '找不到页面。');

    const body = request.method === 'HEAD' ? undefined : await readFile(real);
    const headers = { ...security, 'Content-Type': type, 'Content-Length': body?.length ?? file.size };
    if (extension === '.html') headers['Content-Security-Policy'] = htmlPolicy;
    response.writeHead(200, headers);
    response.end(body);
  } catch (error) {
    if (error instanceof URIError) throw new ControlError(400, '请求路径无效。');
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) {
      throw new ControlError(404, '找不到页面。');
    }
    throw error;
  }
}

const server = createServer(async (request, response) => {
  try {
    if (!hostnames.has(request.headers.host) || (request.headers.origin && !origins.has(request.headers.origin))) {
      throw new ControlError(403, '请求来源不在本机控制台。');
    }
    if (!URL.canParse(request.url, 'http://127.0.0.1')) throw new ControlError(400, '请求路径无效。');
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    if (path === '/api/control') {
      if (request.method !== 'POST') throw new ControlError(405, '仅接受 POST 操作请求。');
      if (config.token && !checkBearer(request.headers.authorization, config.token)) {
        throw new ControlError(401, '需要控制台访问令牌。');
      }
      const data = await dispatchControl(controller, await readPayload(request));
      json(response, 200, { ok: true, data });
      return;
    }
    if (!['GET', 'HEAD'].includes(request.method)) throw new ControlError(405, '请求方法不受支持。');
    await serveStatic(path, request, response);
  } catch (error) {
    const { status, body } = presentControlError(error);
    if (status >= 500) process.stderr.write(`[appfoundry] ${safeDiagnostic(error.message)}\n`);
    if (!response.headersSent) json(response, status, body);
    else response.end();
  }
});

const abort = new AbortController();
for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => {
  abort.abort();
  server.close();
  server.closeIdleConnections();
});
const listening = new Promise(resolve => server.once('listening', resolve));
server.listen(config.port, '127.0.0.1', () => {
  process.stdout.write(`AppFoundry · http://127.0.0.1:${config.port}\n`);
});
server.on('error', error => {
  process.stderr.write(`[appfoundry] ${safeDiagnostic(error.message)}\n`);
  process.exitCode = 1;
  abort.abort();
});
try {
  await Promise.race([listening, new Promise(resolve => abort.signal.addEventListener('abort', resolve, { once: true }))]);
  if (!abort.signal.aborted) await runWorker(config, abort.signal);
} finally {
  server.close();
}
