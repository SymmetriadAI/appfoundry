import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { withWebRequest } from '../lib/web-journey-runner.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

async function localApp(t) {
  const calls = [];
  const server = createServer((request, response) => {
    if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><input aria-label="Draft">');
      return;
    }
    calls.push(request.method + ' ' + request.url);
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ saved: true }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  const request = (url = '/update', method = 'POST') => page.evaluate(async ({ url, method }) => {
    const response = await fetch(url, { method });
    return { status: response.status, json: await response.json() };
  }, { url, method });
  return { page, calls, request };
}

const match = { path: '/update', method: 'POST' };
const failure = { status: 503, json: { retryable: true } };
const live = { status: 200, json: { saved: true } };
const browserTest = { skip: chromiumUnavailable, timeout: 20000 };

test('a one-shot HTTP failure preserves other traffic and lets retries reach the real server', browserTest, async t => {
  const { page, calls, request } = await localApp(t);
  const options = { ...match, failure, query: { mode: 'save' } };
  const url = '/update?mode=save';
  const outcomes = await withWebRequest(page, options, async () => {
    assert.deepEqual(await request(url, 'GET'), live);
    assert.deepEqual(await request('/update?mode=read'), live);
    assert.deepEqual(await request('/update-other?mode=save'), live);
    return Promise.all([request(url), request(url)]);
  });
  assert.deepEqual(outcomes.map(r => r.status).sort(), [200, 503]);
  assert.deepEqual(outcomes.find(r => r.status === 503), failure);
  assert.equal(calls.filter(c => c === 'POST ' + url).length, 1);
  assert.deepEqual(await request(url), live);
  assert.equal(calls.filter(c => c === 'POST ' + url).length, 2);
  assert.deepEqual(await withWebRequest(page, { ...match, method: 'GET', failure }, () => request('/update', 'GET')), failure);
  assert(!calls.includes('GET /update'));
});

test('edits can interleave with a real pending request and a second action without dropping either', browserTest, async t => {
  const { page, calls, request } = await localApp(t);
  const draft = page.getByRole('textbox', { name: 'Draft' });
  const prior = [];
  await page.route('**/update*', route => {
    prior.push(route.request().method());
    return route.fallback();
  });
  await draft.fill('initial');
  const result = await withWebRequest(page, {
    ...match, async whilePending() {
      assert(!calls.includes('POST /update'));
      await draft.fill('revised');
      assert.deepEqual(await request('/update?later=1'), live);
      assert(!calls.includes('POST /update'));
    },
  }, () => request());
  assert.deepEqual(result, live);
  assert.equal(await draft.inputValue(), 'revised');
  assert.deepEqual(calls.filter(c => c.startsWith('POST')), ['POST /update?later=1', 'POST /update']);
  assert.deepEqual(prior, ['POST', 'POST']);
});

test('missing requests, handler failures and trigger errors surface in the test and release the route', browserTest, async t => {
  const { page, calls, request } = await localApp(t);
  const invoke = (options, trigger) => withWebRequest(page, { ...match, ...options }, trigger);
  await assert.rejects(invoke({ failure: { status: 200 } }, request), /failure/);
  await assert.rejects(invoke({ failure, whilePending() {} }, request), /failure/);
  await assert.rejects(invoke({ failure }, () => { throw new Error('trigger failed'); }), /trigger failed/);
  await assert.rejects(invoke({ failure, timeoutMs: 100 }, () => request('/unrelated')), /not observed/);
  assert.deepEqual(await request(), live);
  await assert.rejects(invoke({ whilePending() { throw new Error('edit failed'); } },
    () => request().catch(() => null)), /edit failed/);
  assert.equal(calls.filter(c => c === 'POST /update').length, 1);
  assert.deepEqual(await request(), live);
  assert.equal(calls.filter(c => c === 'POST /update').length, 2);
});
