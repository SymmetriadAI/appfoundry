import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';

const assets = new Map([['/', ['index.html', 'text/html']], ['/app.css', ['app.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']]]);
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (!assets.has(pathname)) return res.writeHead(404).end();
  const [path, mime] = assets.get(pathname);
  const bytes = await readFile('dist/' + path);
  res.writeHead(200, { 'Content-Type': mime }).end(bytes);
});
const browser = await chromium.launch();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
export async function shutdown() {
  try { await browser.close(); }
  finally { server.close(); server.closeAllConnections(); }
}

export async function openTrial({ locale, route, viewport, records, reducedMotion }) {
  const photos = records.map(record => ({ ...record, version: 1 }));
  const context = await browser.newContext({ locale, viewport, reducedMotion, storageState: {
    cookies: [], origins: [{ origin, localStorage: [{ name: 'photos', value: JSON.stringify(photos) }] }],
  } });
  const page = await context.newPage();
  const external = [];
  page.on('request', req => { if (new URL(req.url()).origin !== origin) external.push(req.url()); });
  const readRecords = async () => {
    const { origins } = await context.storageState();
    const stored = origins.find(item => item.origin === origin).localStorage.find(item => item.name === 'photos');
    return JSON.parse(stored.value).map(({ key, label, state }) => ({ key, label, state }));
  };
  await page.goto(origin + route);
  await page.locator('section[data-af-state="default"]').waitFor({ timeout: 5000 });
  return { page, readRecords, close: () => context.close(), external };
}

export function start(locale = 'en', viewport = { width: 1440, height: 900 }, reducedMotion) {
  return openTrial({ locale, route: '/', viewport, reducedMotion, records: ['A', 'B'].map(label =>
    ({ label, key: label.toLowerCase(), state: 'pending' })) });
}

// Fill this disposable browser origin to its real storage quota. Changing
// "pending" to "approved" needs one more byte and the next write must fail.
export async function fillStorage(page) {
  await page.evaluate(() => {
    for (let size = 2 ** 22; size; size = Math.floor(size / 2)) {
      try { globalThis.localStorage.setItem(String(size), 'x'.repeat(size)); }
      catch (error) { if (error.name !== 'QuotaExceededError') throw error; }
    }
    for (let i = 0; i < 64; i++) {
      try { globalThis.localStorage.setItem(String.fromCharCode(65 + i), ''); }
      catch (error) { if (error.name === 'QuotaExceededError') break; throw error; }
    }
  });
}

export async function open({ caseId }) {
  const { page, close, readRecords, external } = await start();
  return { close, async step({ event, edge }) {
    const locator = page.locator('[data-af-feedback]');
    if (event === 'case' && caseId !== 'approve-once') {
      let result;
      if (caseId === 'private') result = external.length === 0;
      else if (caseId === 'photo-ui') result = await page.evaluate(() =>
        globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth);
      else {
        assert.equal(caseId, 'web-i18n-product');
        await page.getByText('中文', { exact: true }).click();
        await page.reload();
        result = await page.locator('h1').innerText() === '审核照片';
      }
      return { locator, outcome: 'accept', effects: {}, facts: { result } };
    }
    const before = await readRecords();
    if (edge) await fillStorage(page);
    await page.getByRole('button', { name: 'Approve B' }).click();
    await page.locator('[data-af-feedback]:not([data-af-feedback="default"])').waitFor({ timeout: 3000 });
    const after = await readRecords();
    const pending = after.filter(row => row.state === 'pending').length;
    assert.equal(await page.getByLabel('Pending').innerText(), String(pending));
    const changed = after.some((row, i) => row.state !== before[i].state);
    const feedback = await locator.getAttribute('data-af-feedback');
    if (event === 'case') return { locator, outcome: 'accept', effects: {}, facts: { result: changed && pending === 1 } };
    return { locator, outcome: changed ? 'accept' : 'exception', effects: changed ? { photo: 'write' } : {},
      facts: { pending, feedback } };
  } };
}
