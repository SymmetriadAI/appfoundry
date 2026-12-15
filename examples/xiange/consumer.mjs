// Run with node examples/xiange/consumer.mjs <built Xiange project>.
// Exercise the same build over HTTP and as a portable offline file.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchChromium } from '../../lib/browser-host.mjs';
import { observeFeature } from '../../lib/feature-probe.mjs';
import { batches, ordered, day, oracle } from './expectations.mjs';
import { defaultProject, serve } from './serve.mjs';
import { packageApp } from './portable.mjs';

const project = process.argv[2] ?? defaultProject;

const output = fileURLToPath(new URL('../../test-results/xiange/consumer/', import.meta.url));
await mkdir(output, { recursive: true });
const checks = [];
const note = (width, scenario) => {
  checks.push({ width, scenario });
  console.log(width, scenario);
};
async function inventory(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('xiange-fridge');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('inventory', 'readonly');
          const get = tx.objectStore('inventory').get('fridge');
          tx.oncomplete = () => {
            db.close();
            resolve(get.result);
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      })
  );
}
async function fit(page) {
  const dimensions = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(dimensions[0] <= dimensions[1], '页面横向溢出 ' + dimensions);
}
async function compare(page, model) {
  const expected = model.remaining();
  const db = await inventory(page);
  const actual = db.batches
    .filter((item) => item.portions > 0)
    .sort((a, b) => (a.date || 'z').localeCompare(b.date || 'z'))
    .map((item) => [item.name, item.portions, item.date]);
  assert.deepEqual(
    actual,
    expected.map((item) => [item.name, item.count, item.date])
  );
  assert.equal(Boolean(db.undo), model.undoable);
  await checkRows(page, expected);
  await fit(page);
  return db;
}
async function screenshot(page, id) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: output + id + '.png', animations: 'disabled', fullPage: true });
}
async function fresh(browser, width) {
  const context = await browser.newContext({
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    hasTouch: width < 500,
    isMobile: width < 500,
    viewport: { width, height: width === 390 ? 844 : 900 },
    reducedMotion: width === 390 ? 'reduce' : 'no-preference',
  });
  const external = [],
    errors = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== new URL(site.url).origin) external.push(url.origin);
  });
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
  context.setDefaultTimeout(6000);
  async function open() {
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(day + 'T12:00:00+08:00'));
    await page.goto(site.url);
    await ready(page);
    return page;
  }
  const close = async () => {
    await context.close();
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  };
  return { context, open, close };
}

async function household(browser, width) {
  const { open, context, close } = await fresh(browser, width);
  const page = await open();
  const model = oracle();
  await checkEmpty(page);
  await fit(page);
  await screenshot(page, 'empty-' + width);
  await page.locator('#add').click();
  await page.locator('#food-name').fill('燕麦奶');
  await page.locator('#portions').fill('3');
  for (const [label, value] of [
    ['今天', day],
    ['后天', '2026-12-15'],
    ['明天', '2026-12-14'],
    ['清空', ''],
  ]) {
    await page.getByRole('button', { name: label, exact: true }).click();
    assert.equal(await page.locator('#expiry').inputValue(), value);
    if (label === '明天') await page.screenshot({ path: output + 'add-' + width + '.png', animations: 'disabled' });
  }
  await page.locator('#cancel').click();
  await checkEmpty(page);
  note(width, '快捷日期按本地日历填写，清空和取消不写入库存');
  const ids = [];
  for (const row of batches) {
    await add(page, ...row);
    ids.push(model.add(...row));
  }
  const before = await compare(page, model);
  assert.deepEqual(
    model.remaining().map((x) => x.id),
    ordered.map((index) => ids[index])
  );
  await checkGroups(page);
  await screenshot(page, 'inventory-' + width);
  note(width, '空库存录入六批，含同名、无日期、昨天至大后天的临界日期');
  const oldId = before.batches.find((b) => b.name === '燕麦奶' && b.date === day).id;
  await consume(page, '燕麦奶', 0, 1);
  model.consume(ids[3], 1);
  const reduced = await compare(page, model);
  assert.equal(reduced.undo.batchId, oldId);
  const extra = ['燕麦奶', 6, '2026-12-17'];
  await add(page, ...extra);
  model.add(...extra);
  const added = await compare(page, model);
  assert.deepEqual(added.undo, reduced.undo);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  const response = await page.reload();
  assert.ok(response.fromServiceWorker());
  await ready(page);
  await compare(page, model);
  await screenshot(page, 'undo-' + width);
  await undo(page);
  model.undo();
  const restored = await compare(page, model);
  const original = restored.batches.find((b) => b.id === oldId);
  assert.deepEqual([original.name, original.date, original.portions], ['燕麦奶', day, 1]);
  assert.deepEqual(
    restored.batches.filter((b) => b.name === '燕麦奶' && b.id !== oldId),
    added.batches.filter((b) => b.name === '燕麦奶' && b.id !== oldId)
  );
  await cannotUndo(page);
  await screenshot(page, 'restored-' + width);
  note(width, '用完后新增同名批次，断网重载后撤销，只恢复原编号且不可重复撤销');
  await consume(page, '土豆', 0, 3);
  model.consume(ids[1], 3);
  await compare(page, model);
  await consume(page, '橙子', 0, 2);
  model.consume(ids[5], 2);
  await compare(page, model);
  await undo(page);
  model.undo();
  await compare(page, model);
  await cannotUndo(page);
  note(width, '离线连续扣减，只能撤销最后一次，保留前次扣减结果');
  await context.setOffline(false);
  await midnight(page);
  note(width, '本机日期跨到次日后按新日期分组');
  await close();
  note(width, '无外部请求，无脚本异常，无页面横向溢出');
}

const rows = (page) => page.locator('#stock-content .batch');
const deduct = (page, name, index) => page.getByRole('button', { name: '扣减 ' + name, exact: true }).nth(index);
const undoButton = (page) => page.locator('#undo-action');
async function ready(page) {
  await page.locator('#add:enabled').waitFor();
}
async function checkEmpty(page) {
  await page.locator('#samples:enabled').waitFor();
  assert.equal(await rows(page).count(), 0);
}
async function checkRows(page, expected) {
  assert.deepEqual(
    await rows(page).evaluateAll((items) =>
      items.map((row) => [
        row.querySelector('strong').innerText,
        Number.parseInt(row.querySelector('.portions').innerText, 10),
        row.querySelector('.batch-copy span').innerText,
      ])
    ),
    expected.map((item) => [item.name, item.count, item.date ? item.date + ' 到期' : '未填写到期日'])
  );
}
async function add(page, name, count, date) {
  const previous = await rows(page).count();
  await page.locator('#add').click();
  await page.locator('#food-name').fill(name);
  await page.locator('#portions').fill(String(count));
  await page.locator('#expiry').fill(date);
  await fit(page);
  await page.locator('#save').click();
  await page.locator('#editor').waitFor({ state: 'hidden' });
  await rows(page).nth(previous).waitFor();
}
async function consume(page, name, index, count) {
  await deduct(page, name, index).click();
  await page.locator('#portions').fill(String(count));
  await page.locator('#save').click();
  await page.locator('#editor').waitFor({ state: 'hidden' });
  await undoButton(page).waitFor();
}
async function undo(page) {
  await undoButton(page).click();
  await page.locator('[data-af-state="undo-restored"]').waitFor();
  await cannotUndo(page);
}
async function cannotUndo(page) {
  assert.equal(await page.locator('#undo-action:enabled').count(), 0);
}
async function checkGroups(page, counts = [1, 3, 1, 1]) {
  for (const [i, id] of ['expired', 'soon', 'later', 'unknown'].entries()) {
    const block = page.locator('#stock-content .group.' + id);
    assert.equal(await block.locator('li').count(), counts[i], id);
  }
}
async function midnight(page) {
  await page.clock.setFixedTime(new Date('2026-12-14T00:00:01+08:00'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('#stock-content .expired li').nth(1).waitFor();
  await checkGroups(page, [2, 3, 1, 1]);
}
async function probe(page) {
  const marker = page.locator('[data-af-feature="view-inventory"][data-af-state="inventory-empty"]').first();
  const { rows: spec } = JSON.parse(await readFile(resolve(project, '.appfoundry/requirements.json'), 'utf8'));
  const input = spec.find((row) => row.id === 'view-inventory');
  const observe = (feature) =>
    observeFeature(
      spec.map((row) => (row === input ? feature : row)),
      input.caseIds[0],
      marker
    );
  const actual = await observe(input);
  assert.equal(actual.state, 'inventory-empty');
  for (const mismatch of [{ route: '/wrong' }, { id: 'other-page' }, { states: ['default'] }]) {
    await assert.rejects(
      observe({ ...input, page: { ...input.page, ...mismatch } }),
      /agreed route, page and state/
    );
  }
  note(390, '真实空页面匹配，错误路由、页面 ID、状态三种契约都被拒绝');
}

async function acrossTabs(browser) {
  const { open, close } = await fresh(browser, 390);
  const page = await open();
  await checkEmpty(page);
  await probe(page);
  await add(page, '梨', 5, '');
  await add(page, '牛奶', 4, '2026-12-16');
  await consume(page, '梨', 0, 1);
  const other = await open();
  await undoButton(other).waitFor();
  // Hold one tab within its click task while a second tab commits a different deduction.
  const dialog = page.waitForEvent('dialog');
  const oldClick = page.evaluate(() => {
    const old = document.getElementById('undo-action');
    window.alert('暂停第一个标签页的操作');
    old.click();
  });
  const paused = await dialog;
  try {
    await consume(other, '牛奶', 0, 2);
  } finally {
    await paused.accept();
    await oldClick;
  }
  await page
    .locator('#undo')
    .getByText(/牛奶.*2/)
    .waitFor();
  const current = await inventory(page);
  assert.deepEqual(
    current.batches.map((b) => b.portions),
    [4, 2]
  );
  assert.equal(current.undo.batchId, current.batches[1].id);
  await undo(page);
  const restored = await inventory(page);
  assert.deepEqual(
    restored.batches.map((b) => b.portions),
    [4, 4]
  );
  note(390, '两页并发，旧撤销不会误撤新扣减，也不会清除新资格');
  await deduct(page, '梨', 0).click();
  await page.locator('#portions').fill('2');
  await consume(other, '梨', 0, 1);
  await undo(other);
  await page.locator('[data-af-state="deduct-reselect"]').waitFor();
  await page
    .locator('#editor-context')
    .getByText(/剩余 4 份/)
    .waitFor();
  assert.equal(await page.locator('#portions').inputValue(), '');
  await page.locator('#save').click();
  await page.locator('#portion-error').waitFor();
  assert.equal((await inventory(page)).batches[0].portions, 4);
  await screenshot(page, 'reselect');
  note(390, '另一页扣减再撤销，余量回到原值，旧表单仍需重选');
  await close();
}

async function portable(browser) {
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 390, height: 844 },
    offline: true,
  });
  context.setDefaultTimeout(6000);
  const network = [],
    errors = [];
  context.on('request', (request) => {
    if (/^https?:/.test(request.url())) network.push(request.url());
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.goto(pathToFileURL(portableFile).href);
  await ready(page);
  await checkEmpty(page);
  await page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth));
  await add(page, '橙子', 3, '');
  await consume(page, '橙子', 0, 3);
  await checkEmpty(page);
  await page.reload();
  await ready(page);
  await undo(page);
  await checkRows(page, [{ name: '橙子', count: 3, date: '' }]);
  await fit(page);
  await context.close();
  assert.deepEqual(network, []);
  assert.deepEqual(errors, []);
  note(390, '单文件断网首次打开、录入、用完、重载和撤销，不请求网络');
}

async function narrow(browser) {
  const { open, close } = await fresh(browser, 390);
  const page = await open();
  await checkEmpty(page);
  const name = '手作全麦核桃蔓越莓乡村面包（冷冻分装）';
  await page.locator('#samples').click();
  await rows(page).nth(3).waitFor();
  await add(page, name, 99, day);
  await fit(page);
  await screenshot(page, 'long-name-390');
  const button = deduct(page, name, 0);
  await button.scrollIntoViewIfNeeded();
  const bounds = await button.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await consume(page, name, 0, 1);
  await fit(page);
  await undo(page);
  assert.equal(await rows(page).filter({ hasText: name }).locator('.portions').innerText(), '99 份');
  const help = page.getByRole('heading', { name: '日期分组' });
  await help.scrollIntoViewIfNeeded();
  assert.ok((await help.boundingBox()).y < 844);
  await close();
  note(390, '长食材名与两位数份数同屏，能扣减、撤销和滚动到日期分组说明');
}

const portableFile = resolve(output, 'xiange.html');
await packageApp(project, portableFile);
const site = await serve(0, project);
let browser;
try {
  browser = await launchChromium();
  await portable(browser);
  for (const width of [390, 1440]) await household(browser, width);
  await acrossTabs(browser);
  await narrow(browser);
  await writeFile(output + 'checks.json', JSON.stringify(checks, null, 2) + '\n');
} finally {
  await Promise.all([browser?.close(), site.close()]);
}
