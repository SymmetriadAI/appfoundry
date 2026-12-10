import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { browserPage, build, data, runHref, serveBuild, success, workbench } from './browser-harness.mjs';

const budgets = JSON.parse(await readFile(new URL('./performance-budgets.json', import.meta.url), 'utf8'));
const p95 = samples => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1];

test('web-performance · 500 条运行、250 条事件与 4× CPU 限速', async t => {
  const server = await serveBuild();
  t.after(() => server.close());
  const snapshot = workbench();
  const run = data('get-reverifying');
  snapshot.runs = Array.from({ length: 500 }, (_, i) => {
    const original = snapshot.runs[i % snapshot.runs.length];
    return { ...original, id: `fixture-${i}`, title: `项目 ${String(i).padStart(3, '0')} · ${original.title}` };
  });
  for (const index of [30, 490]) snapshot.runs[index].updatedAt = '2027-01-01T00:00:00Z';
  run.events = Array.from({ length: 250 }, (_, i) => {
    const event = run.events[i % run.events.length];
    return { ...event, id: `event-${i}`, message: `${event.message} · 事件 ${i + 1}` };
  });
  const { page, context, calls, browser } = await browserPage(t,
    input => success(input.action === 'list' ? snapshot : run),
    { viewport: { width: 390, height: 844 }, hasTouch: true });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  const assets = new Set();
  page.on('response', response => {
    if (response.url().startsWith(server.url + '/assets/')) assets.add(new URL(response.url()).pathname);
  });
  for (const path of ['/', '/?view=new', runHref(run)]) {
    assets.clear();
    await page.goto(server.url + path);
    await page.locator('h1').waitFor();
    let js = 0;
    let css = 0;
    for (const name of [...assets].sort()) {
      const bytes = gzipSync(await readFile(join(build, name))).length;
      if (name.endsWith('.js')) js += bytes;
      if (name.endsWith('.css')) css += bytes;
      t.diagnostic(`${path} ${name} gzip ${bytes} B`);
    }
    t.diagnostic(`${path} gzip JavaScript ${js} B，CSS ${css} B`);
    assert.ok(js > 0 && js <= budgets.javascriptGzipBytes, `${path} JavaScript ${js} B，预算 ${budgets.javascriptGzipBytes} B`);
    assert.ok(css > 0 && css <= budgets.cssGzipBytes, `${path} CSS ${css} B，预算 ${budgets.cssGzipBytes} B`);
  }

  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.goto(server.url);
  const search = page.getByRole('searchbox');
  await search.waitFor();
  assert.equal(calls.filter(call => call.action === 'artifact').length, 0);

  async function measure({ target, expected, trigger, action }) {
    await page.evaluate(({ target, expected, trigger }) => {
      window.measurement = new Promise(resolve => {
        let started;
        document.querySelector(target).addEventListener(trigger, () => { started = performance.now(); }, { capture: true, once: true });
        const observer = new MutationObserver(() => {
          if (started === undefined || !document.querySelector(expected)) return;
          observer.disconnect();
          requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - started), 0));
        });
        observer.observe(document.getElementById('main-content'), { childList: true, subtree: true, attributes: true, characterData: true });
      });
    }, { target, expected, trigger });
    await action();
    return page.evaluate(() => window.measurement);
  }

  const searches = [];
  for (let trial = 0; trial < 23; trial++) {
    const sample = trial % 3;
    const value = sample === 0 ? '项目 0' : sample === 1 ? '项目 212' : '';
    const expected = sample === 0 ? '[data-run="fixture-30"]:not(:has([hidden]))'
      : sample === 1 ? '[data-run="fixture-212"]' : '[data-run="fixture-490"]';
    const time = await measure({ target: '#run-search', expected, trigger: 'input', action: () => search.fill(value) });
    if (trial >= 3) searches.push(time);
  }

  await search.fill('');
  const more = page.getByRole('button', { name: /^显示更多待处理运行/ });
  const pending = page.getByRole('region', { name: '待处理' });
  const initial = await pending.locator('[data-run]').count();
  await more.click();
  await page.waitForFunction(count => document.querySelectorAll('[data-group="pending"] [data-run]').length > count, initial);
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-run'));
  await page.goto(server.url + runHref(run));
  const activity = page.getByRole('tab', { name: '全部动态' });
  const logs = page.getByRole('tab', { name: '阶段日志' });
  await activity.waitFor();
  const switches = [];
  for (let trial = 0; trial < 23; trial++) {
    const control = trial % 2 ? logs : activity;
    const id = await control.getAttribute('id');
    const time = await measure({ target: `[id="${id}"]`, expected: `[role="tabpanel"][aria-labelledby="${id}"]:not([hidden]) .events li`,
      trigger: 'mousedown', action: () => control.click() });
    if (trial >= 3) switches.push(time);
  }
  const searchP95 = p95(searches);
  const switchP95 = p95(switches);
  t.diagnostic(`Chromium ${browser.version()} · 搜索 ${searches.length} 次 p95 ${searchP95.toFixed(1)} ms · 标签切换 ${switches.length} 次 p95 ${switchP95.toFixed(1)} ms`);
  assert.ok(searchP95 <= budgets.searchP95Ms, `搜索 p95 ${searchP95.toFixed(1)} ms 超过 ${budgets.searchP95Ms} ms`);
  assert.ok(switchP95 <= budgets.evidenceTabP95Ms, `标签切换 p95 ${switchP95.toFixed(1)} ms 超过 ${budgets.evidenceTabP95Ms} ms`);
  assert.equal(calls.filter(call => call.action === 'artifact').length, 0);
});
