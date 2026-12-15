import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { build, data, launch, noOverflow, refocus, repo, runHref, screenshot, serveBuild } from './browser-harness.mjs';
import { createController } from '../../lib/engine.mjs';
import { flowJourney } from '../../lib/user-flows.mjs';
import { optionalDesignGuidance } from '../../lib/design-references.mjs';
import { createStore } from '../../lib/store.mjs';
import { createWorker } from '../../lib/worker.mjs';
import vercel from '../../vercel.json' with { type: 'json' };

const runCommand = promisify(execFile);

test('design reviews reach new project recommendations through the control API and SQLite', async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-library-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const server = await serveBuild({ controller });
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const id = 'pixel-art-retro-arcade';
  const route = server.url + '/design-library.html?view=review&item=' + id;
  await page.goto(route);
  await page.getByRole('heading', { name: '像素与复古街机', exact: true }).waitFor();
  await noOverflow(page);
  await screenshot(page, 'design-review-pixel.png');
  await page.getByLabel('新运行推荐方式').selectOption('only');
  await page.getByText('推荐方式已保存').waitFor();
  const stale = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce' });
  await stale.goto(route);
  const draft = stale.locator('#review-note');
  await draft.fill('建议只用于个人作品集');
  const note = page.locator('#review-note');
  await note.fill('仅在短图标上使用像素图形');
  await page.getByRole('button', { name: '选为精选' }).click();
  await page.getByText('撤销', { exact: true }).waitFor();
  const conflict = stale.waitForResponse(response => response.url().endsWith('/api/control') &&
    response.request().postDataJSON().action === 'review_design');
  await stale.getByRole('button', { name: '排除推荐' }).click();
  await stale.getByRole('button', { name: '载入最新结果' }).click();
  const saved = stale.getByRole('article').getByText(/当前记录为「仅在短图标上使用像素图形」/);
  await saved.waitFor();
  assert.deepEqual({
    conflict: (await conflict).status() === 409,
    'peer-note-visible': await saved.isVisible(),
    'draft-intact': await draft.inputValue() === '建议只用于个人作品集',
  }, flowJourney('review-draft-conflict', 'reviewer').facts);
  await stale.close();
  await page.goto(route);
  await note.waitFor();
  assert.equal(await note.inputValue(), '仅在短图标上使用像素图形');
  assert.equal(await page.getByLabel('新运行推荐方式').inputValue(), 'only');
  const project = { title: '晨间记录', idea: '像素手账，支持打卡', platforms: ['web'] };
  const first = await controller.start(project);
  await page.getByRole('button', { name: '排除推荐' }).click();
  await page.getByText('撤销', { exact: true }).waitFor();
  const second = await controller.start(project);
  const { runs } = await store.read();
  const input = run => optionalDesignGuidance(project.idea, 'build', { selection: runs[run.id].designSelection });
  const withSample = await input(first);
  assert.deepEqual(withSample.styleIds, [id]);
  assert.deepEqual(withSample.benchmarks, []);
  assert.doesNotMatch(JSON.stringify(withSample), /仅在短图标/);
  assert.deepEqual((await input(second)).images, []);
  const restarted = createController(createStore({ home, url: '', key: '' }));
  assert.equal((await restarted.design_reviews()).items[id].status, 'excluded');
});

test('recovery-after-repair-budget · 从验收失败经 HTTP 追加修复、复验和 Git 交付', async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-recovery-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const server = await serveBuild({ controller });
  t.after(() => server.close());
  const run = await controller.start({
    title: '额度耗尽后的恢复', idea: '验证分数更新并交付 Git 提交。', platforms: ['web'], maxRepairs: 1,
  });
  const inspect = () => controller.get({ runId: run.id });
  const verificationFile = '.appfoundry/verification.json';
  const worker = createWorker(store, {
    home,
    async executeStage({ stage, cwd, run }) {
      if (stage === 'integration') {
        await writeFile(join(cwd, 'score.mjs'), 'export default 0;\n');
        await writeFile(join(cwd, 'acceptance.test.mjs'), [
          "import assert from 'node:assert/strict';", "import score from './score.mjs';", 'assert.equal(score, 2);',
        ].join('\n') + '\n');
      }
      if (stage === 'debug') await writeFile(join(cwd, 'score.mjs'), `export default ${run.repairCount + 1};\n`);
      if (stage === 'verify') {
        await mkdir(join(cwd, '.appfoundry'), { recursive: true });
        const exitCode = await runCommand(process.execPath, ['--test', 'acceptance.test.mjs'], {
          cwd, env: { PATH: process.env.PATH },
        }).then(
          () => 0, error => { if (error.code === 1) return 1; throw error; },
        );
        const passed = exitCode === 0;
        const result = {
          passed, infrastructure: false, commandsPassed: passed, attempt: run.stages.verify.attempt,
          evidence: [{ id: 'score-acceptance', passed, exitCode }],
        };
        await writeFile(join(cwd, verificationFile), JSON.stringify(result));
        return {
          passed, result, summary: passed ? '分数验收通过' : '分数尚未达到验收条件',
          artifacts: [{ path: verificationFile, label: '验收命令与独立审查报告' }],
        };
      }
      return { summary: stage };
    },
  });
  for (let index = 0; index < 12 && await worker.tick(); index++) { /* Drive the worker until the queue is idle. */ }
  const failed = await inspect();
  assert.equal(failed.status, 'failed', failed.error);
  assert.equal(failed.repairCount, 1, `停在 ${failed.currentStage}，${failed.error}`);
  assert.equal(failed.stages.verify.attempt, 2);
  assert.equal(failed.verification.evidence[0].exitCode, 1);

  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  const responses = action => page.waitForResponse(response => response.url().endsWith('/api/control') &&
    response.request().postDataJSON().action === action);
  const repair = page.getByRole('button', { name: '增加 1 轮并继续修复' });
  const report = page.getByRole('button', { name: '查看最新验收报告' });
  const blocker = page.getByRole('list', { name: '失败命令' }).getByText('score-acceptance', { exact: true });
  await page.goto(server.url + runHref(run));
  await blocker.waitFor();
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await noOverflow(page);
    for (const item of [blocker, repair, report]) {
      const box = await item.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= height, `${width}px 首屏应显示 ${await item.innerText()}`);
    }
    await screenshot(page, `recovery-failed-${width}.png`);
  }

  const recheck = responses('retry');
  await page.getByRole('button', { name: '重新验收', exact: true }).click();
  const recheckResponse = await recheck;
  assert.deepEqual(recheckResponse.request().postDataJSON(), { action: 'retry', runId: run.id, expectedVerifyAttempt: 2 });
  const rechecked = await recheckResponse.json();
  assert.equal(rechecked.data.currentStage, 'verify');
  assert.equal(rechecked.data.maxRepairs, 1);
  await worker.tick();
  const replayed = await inspect();
  assert.equal(replayed.status, 'failed');
  assert.equal(replayed.stages.verify.attempt, 3);
  assert.equal(replayed.stages.debug.attempt, 1);
  await refocus(page, 'get');
  await repair.waitFor();
  await page.getByText('第 3 次尝试', { exact: true }).waitFor();

  const preview = responses('artifact');
  await report.click();
  const previewResponse = await preview;
  assert.equal(previewResponse.request().postDataJSON().artifactId, replayed.artifacts.at(-1).id);
  assert.equal(JSON.parse((await previewResponse.json()).data.content).attempt, 3);

  const continued = responses('retry');
  await repair.click();
  const response = await continued;
  assert.deepEqual(response.request().postDataJSON(), {
    action: 'retry', runId: run.id, continueRepair: true, expectedVerifyAttempt: 3,
  });
  const queued = (await response.json()).data;
  assert.equal(queued.status, 'queued');
  assert.equal(queued.currentStage, 'debug');
  assert.equal(queued.maxRepairs, 2);
  assert.equal(queued.checkpoint, replayed.checkpoint);
  await page.getByText('已追加 1 轮修复，修复后会重新验收。', { exact: true }).waitFor();

  await worker.tick();
  const repaired = await inspect();
  assert.equal(repaired.currentStage, 'verify');
  assert.equal(repaired.repairCount, 2);
  assert.equal(repaired.verification.stageAttempt, 3);
  await worker.tick();
  const passed = await inspect();
  assert.equal(passed.currentStage, 'delivery');
  assert.equal(passed.verification.stageAttempt, 4);
  assert.equal(passed.verification.evidence[0].exitCode, 0);
  await worker.tick();
  const delivered = await inspect();
  assert.equal(delivered.status, 'completed', delivered.error);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: delivered.workspace, encoding: 'utf8' }).trim(),
    delivered.deliveryCommit);
  assert.equal(await readFile(join(delivered.workspace, 'score.mjs'), 'utf8'), 'export default 2;\n');
  await refocus(page, 'get');
  await page.getByText('已交付', { exact: true }).first().waitFor();
});

test('local-server-real-contract · auth-denial-and-recovery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'appfoundry-workbench-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'state');
  assert.equal(vercel.installCommand, 'npm ci --ignore-scripts');
  assert.equal(vercel.buildCommand, 'npm run build');
  assert.equal(vercel.outputDirectory, 'dist/web');
  await Promise.all([
    cp(join(repo, 'bin'), join(root, 'bin'), { recursive: true }),
    cp(join(repo, 'lib'), join(root, 'lib'), { recursive: true }),
    cp(join(repo, 'package.json'), join(root, 'package.json')),
    cp(build, join(root, vercel.outputDirectory), { recursive: true }),
    symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir'),
  ]);
  const run = data('get-delivered');
  const other = { ...run, id: '77da571c-abd4-40bf-87c2-000000000017', title: '另一条已结束运行', artifacts: [] };
  const artifact = run.artifacts.find(item => item.stage === 'design');
  const image = run.artifacts.find(item => item.stage === 'prototype');
  const contents = '# 隔离 SQLite 验收证据\n\n本文件通过真实控制 API 读取。';
  const store = createStore({ home, url: '', key: '' });
  await store.transact(state => {
    state.runs[run.id] = run;
    state.runs[other.id] = other;
  });
  await store.putArtifact(run.id, artifact.id, Buffer.from(contents), 'text/markdown; charset=utf-8');
  const imageBytes = Buffer.from(data('artifact-png').content, 'base64');
  await store.putArtifact(run.id, image.id, imageBytes, 'image/png');

  const probe = createServer();
  await new Promise((resolve, reject) => probe.listen(0, '127.0.0.1', resolve).once('error', reject));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  const fixtureToken = randomBytes(24).toString('hex');
  const worker = spawn(process.execPath, ['bin/server.mjs'], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      APPFOUNDRY_HOME: home,
      APPFOUNDRY_TOKEN: fixtureToken,
      APPFOUNDRY_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(worker, 'close');
  closed.catch(() => {});
  let output = '';
  let errors = '';
  worker.stdout.on('data', bytes => { output += bytes; });
  worker.stderr.on('data', bytes => { errors += bytes; });
  t.after(async () => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill();
    await closed;
    assert.ok(!output.includes(fixtureToken) && !errors.includes(fixtureToken), '服务日志不应包含访问令牌');
  });
  let html;
  for (let attempt = 0; attempt < 40; attempt++) {
    html = await fetch(url + '/', { signal: AbortSignal.timeout(1000) }).catch(() => undefined);
    if (html?.ok || worker.exitCode !== null) break;
    await delay(100);
  }
  assert.ok(html?.ok, errors.replaceAll(fixtureToken, '[已隐藏]') || '本机服务未提供生产构建');
  const staticHeaders = vercel.headers.find(rule => rule.source === '/(.*)').headers;
  for (const { key, value } of staticHeaders) assert.equal(html.headers.get(key), value, key);
  assert.equal((await fetch(url + '/api/control', { method: 'POST', headers: { Origin: 'https://example.invalid' } })).status, 403);

  const browser = await launch();
  const browserLogs = [];
  t.after(async () => {
    await browser.close();
    assert.ok(browserLogs.every(entry => !entry.includes(fixtureToken)), '浏览器日志不应包含访问令牌');
  });
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  page.on('console', entry => browserLogs.push(entry.text()));
  page.on('pageerror', error => browserLogs.push(error.message));
  const api = [];
  const assets = new Set();
  await page.addInitScript(() => {
    window.policyViolations = [];
    document.addEventListener('securitypolicyviolation', event => window.policyViolations.push(event.violatedDirective));
  });
  page.on('response', response => {
    if (response.url() === url + '/api/control') {
      const body = response.json().catch(error => ({ error }));
      api.push({ response, body });
    }
    if (response.ok() && response.url().startsWith(url + '/assets/')) {
      assets.add(response.headers()['content-type']?.split(';')[0]);
    }
  });
  await page.goto(url);
  const token = page.getByLabel('访问令牌');
  await token.fill('invalid-fixture-token');
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.getByText('访问令牌无效或已失效，请重新输入。').waitFor();
  await token.fill(fixtureToken);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.getByRole('link', { name: run.title }).waitFor();
  await page.goto(url + '/?view=new');
  await page.getByLabel('项目名称').waitFor();
  assert.deepEqual([...assets].sort(), ['text/css', 'text/javascript']);
  await page.goto(url + runHref(run));
  await page.getByRole('heading', { name: run.title }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: run.title }).waitFor();
  await page.locator('[data-stage="design"]').click();
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await page.locator('pre').waitFor();
  assert.equal(await page.locator('pre').textContent(), contents);
  await page.locator('[data-stage="prototype"]').click();
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#stage-evidence img')?.naturalWidth > 0);
  const download = page.waitForEvent('download');
  const imageRequest = page.waitForRequest(request => request.url() === url + '/api/control' &&
    request.postDataJSON()?.action === 'artifact' && request.postDataJSON()?.artifactId === image.id);
  await page.getByRole('button', { name: `下载 ${image.label}`, exact: true }).click();
  const assetRequest = await imageRequest;
  assert.deepEqual(assetRequest.postDataJSON(), { action: 'artifact', runId: run.id, artifactId: image.id });
  assert.equal((await assetRequest.allHeaders()).authorization, `Bearer ${fixtureToken}`);
  const downloaded = await download;
  assert.equal(downloaded.suggestedFilename(), basename(image.path));
  assert.deepEqual(await readFile(await downloaded.path()), imageBytes);
  assert.deepEqual(await page.evaluate(() => window.policyViolations), []);
  assert.equal(api.filter(item => item.response.status() === 401).length, 2);
  for (const [action, matches] of [
    ['list', data => data.runs.some(item => item.id === run.id) && data.requiresAuth],
    ['get', data => data.id === run.id && data.artifacts.some(item => item.id === artifact.id)],
    ['artifact', data => data.filename === 'DESIGN.md' && data.encoding === 'utf8' && data.content === contents],
  ]) {
    const record = api.find(({ response }) => response.status() === 200 && response.request().postDataJSON().action === action);
    assert.ok(record, action);
    const { response } = record;
    assert.equal(response.request().method(), 'POST');
    assert.equal((await response.allHeaders())['cache-control'], 'no-store');
    assert.ok(!response.request().postData().includes(fixtureToken));
    assert.equal((await response.request().allHeaders()).authorization, `Bearer ${fixtureToken}`);
    const result = await record.body;
    if (result.error) throw result.error;
    assert.equal(result.ok, true);
    assert.ok(matches(result.data), action);
  }
  const denied = await page.request.post(url + '/api/control', {
    headers: { Authorization: `Bearer ${fixtureToken}` },
    data: { action: 'artifact', runId: other.id, artifactId: artifact.id },
  });
  assert.equal(denied.status(), 404);
  assert.deepEqual(Object.keys(await denied.json()).sort(), ['error', 'ok']);
  assert.ok(!page.url().includes(fixtureToken));
});

test('two editors merge disjoint model settings and explicitly resolve same-stage conflicts', async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-model-editors-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const controller = createController(createStore({ home, url: '', key: '' }));
  const run = await controller.start({ title: '模型并发编辑', idea: '分阶段保存设置', platforms: ['web'] });
  const server = await serveBuild({ controller });
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN' });
  const a = await context.newPage();
  const b = await context.newPage();
  for (const page of [a, b]) {
    await page.goto(server.url + runHref(run));
    await page.getByText('阶段模型', { exact: true }).click();
  }
  const frontend = page => page.getByLabel('前端实现的模型', { exact: true });
  const backend = page => page.getByLabel('后端实现的模型', { exact: true });
  async function save(page) {
    const response = page.waitForResponse(res => res.url().endsWith('/api/control') &&
      res.request().postDataJSON().action === 'models');
    await page.getByRole('button', { name: '保存模型配置' }).click();
    return (await response).status();
  }

  await frontend(a).fill('front-original');
  await backend(b).fill('back-original');
  assert.equal(await save(a), 200);
  assert.equal(await save(b), 200);
  assert.deepEqual(Object.keys((await controller.get({ runId: run.id })).models).sort(), ['backend', 'frontend']);
  await refocus(a, 'get');
  await frontend(a).fill('front-from-a');
  await frontend(b).fill('front-from-b');
  await backend(b).fill('back-from-b');
  assert.equal(await save(a), 200);
  await refocus(b, 'get');
  const resolve = b.getByRole('button', { name: '载入冲突阶段的最新设置' });
  await resolve.waitFor();
  assert.equal(await b.getByRole('button', { name: '保存模型配置' }).isDisabled(), true);
  await resolve.click();
  assert.equal(await frontend(b).inputValue(), 'front-from-a');
  assert.equal(await backend(b).inputValue(), 'back-from-b');
  assert.equal(await save(b), 200);
  const final = await controller.get({ runId: run.id });
  assert.equal(final.models.frontend.model, 'front-from-a');
  assert.equal(final.models.backend.model, 'back-from-b');
});

test('an offline assigned worker stays visible and a failed run can be ended from the inbox', async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-assigned-worker-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const server = await serveBuild({ controller });
  t.after(() => server.close());
  const { id, title } = await controller.start({ title: '任务执行器恢复', idea: '检查所属执行器', platforms: ['web'] });
  const worker = createWorker(store, { home, workerId: 'original', async executeStage({ stage }) {
    if (stage === 'design') throw new Error('设计阶段失败');
    return { summary: '需求已确认' };
  } });
  await worker.tick();
  const lastSeen = new Date(Date.now() - 25 * 3600_000).toISOString();
  await store.transact(state => { state.workers.original = lastSeen; });
  const other = createWorker(store, { home, workerId: 'other', executeStage: () => assert.fail('工作区属于原执行器') });
  assert.equal(await other.tick(), false);
  const snapshot = await controller.list();
  assert.ok(snapshot.worker.online);
  assert.deepEqual(snapshot.runs[0].assignedWorker, { online: false, lastSeen });

  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 } });
  await page.goto(server.url);
  await page.getByText('等待原执行器恢复', { exact: true }).waitFor();
  await page.getByRole('link', { name: title }).click();
  await page.getByText('等待原执行器恢复', { exact: true }).waitFor();
  await page.locator('.connection').getByText('执行器离线').waitFor();
  assert.equal(await page.locator('.notice time').getAttribute('datetime'), lastSeen);
  await noOverflow(page);
  await worker.tick();
  await refocus(page, 'get');
  await page.getByRole('button', { name: '结束此运行' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '保留待处理' }).click();
  assert.equal((await controller.get({ runId: id })).status, 'failed');
  await page.getByRole('button', { name: '结束此运行' }).click();
  await dialog.getByRole('button', { name: '结束此运行' }).click();
  await page.locator('.run-heading').getByText('已取消').waitFor();
  await page.getByRole('link', { name: '返回工作台' }).click();
  await page.locator('[data-group="past"]').getByRole('link', { name: title }).waitFor();
  assert.equal(await page.locator('[data-group="pending"] a[data-run]').count(), 0);
});
