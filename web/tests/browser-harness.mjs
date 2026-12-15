import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChromium } from '../../lib/browser-host.mjs';
import { ControlError, dispatchControl, presentControlError } from '../../lib/control.mjs';

export const repo = fileURLToPath(new URL('../../', import.meta.url));
export const build = resolve(process.env.APPFOUNDRY_WEB_BUILD || join(repo, 'dist/web'));
const { operations } = JSON.parse(await readFile(new URL('./fixtures.json', import.meta.url), 'utf8'));
const vercel = JSON.parse(await readFile(join(repo, 'vercel.json'), 'utf8'));
const csp = vercel.headers.flatMap(item => item.headers).find(header => header.key === 'Content-Security-Policy').value;
export const fixtures = { ...operations.control.success, ...operations.control.errors };
export const data = id => structuredClone(fixtures[id].body.data);
export const workbench = () => data('list-mixed-online');
export const runHref = run => `/?run=${run.id}`;
export const success = value => ({ status: 200, body: { ok: true, data: value } });
export const failure = (status, error) => ({ status, body: { ok: false, error } });

export async function serveBuild({ controller } = {}) {
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path === '/api/control' && controller) {
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      try {
        if (request.method !== 'POST') throw new ControlError(405, '仅接受 POST 操作请求。');
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const data = await dispatchControl(controller, JSON.parse(Buffer.concat(chunks).toString('utf8')));
        response.end(JSON.stringify({ ok: true, data }));
      } catch (error) {
        const { status, body } = presentControlError(error);
        response.writeHead(status).end(JSON.stringify(body));
      }
      return;
    }
    if (!(path === '/' || path === '/design-library.html' || /^\/assets\/[\w.-]+$/.test(path))) {
      response.writeHead(404).end();
      return;
    }
    const file = path === '/' ? 'index.html' : path;
    try {
      const body = await readFile(join(build, file));
      response.writeHead(200, { 'Content-Type': mime[extname(file)], 'Content-Security-Policy': csp });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

export function launch() {
  const options = process.env.APPFOUNDRY_CHROMIUM_SINGLE_PROCESS === '1'
    ? { args: ['--single-process', '--no-zygote', '--disable-gpu'] } : undefined;
  return launchChromium(options);
}

export async function browserPage(test, resolveRequest, options = {}) {
  const browser = await launch();
  test.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', ...options });
  const page = await context.newPage();
  const calls = [];
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => {
    if (message.text().includes('violates the following Content Security Policy')) failures.push(message.text());
  });
  await page.route('**/api/control', async route => {
    const req = route.request();
    const input = req.postDataJSON();
    const headers = req.headers();
    calls.push(input);
    assert.equal(req.method(), 'POST');
    assert.equal(new URL(req.url()).pathname, '/api/control');
    assert.match(headers['content-type'], /^application\/json/);
    const result = await resolveRequest(input, headers);
    if (!result) return route.fulfill({ status: 404, json: failure(404, '找不到该运行。').body });
    if (result === 'network') return route.abort('failed');
    await route.fulfill({ status: result.status, json: result.body, headers: { 'Cache-Control': 'no-store' } });
  });
  test.after(() => assert.deepEqual(failures, []));
  return { browser, context, page, calls };
}

export async function refocus(page, action, start = () => {}) {
  const response = page.waitForResponse(response =>
    response.url().endsWith('/api/control') && response.request().postDataJSON().action === action);
  start();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await response;
}

export async function noOverflow(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '页面不应横向溢出');
}

export async function screenshot(page, filename) {
  const directory = process.env.APPFOUNDRY_WEB_SCREENSHOTS || join(repo, 'test-results/workbench');
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.activeElement?.blur());
  await page.screenshot({ path: join(directory, filename), fullPage: true });
}
