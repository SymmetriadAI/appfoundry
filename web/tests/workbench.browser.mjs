import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { dispatchControl } from '../../lib/control.mjs';
import { createController } from '../../lib/engine.mjs';
import { createStore } from '../../lib/store.mjs';
import { browserPage, data, failure, fixtures, noOverflow, refocus, runHref, screenshot, serveBuild, success, workbench } from './browser-harness.mjs';

let staticServer;
before(async () => {
  staticServer = await serveBuild();
});
after(async () => {
  await staticServer?.close();
});
const startButton = page => page.getByRole('button', { name: '启动流水线' });
const heading = (page, name) => page.getByRole('heading', { level: 1, name });
const stage = (page, id) => page.locator(`[data-stage="${id}"]`);
const evidence = page => page.locator('#stage-evidence');
const goto = (page, path = '/') => page.goto(staticServer.url + path);
const runLinks = (page, group) => group ? page.locator(`[data-group="${group}"] a[data-run]`) : page.locator('a[data-run]');
const runIds = (page, group) => runLinks(page, group).evaluateAll(links => links.map(link => link.dataset.run));
function focused(locator) {
  return locator.evaluate(element => element.ownerDocument.activeElement === element);
}

test('triage-priority-navigation', async t => {
  const snapshot = workbench();
  const waiting = data('get-waiting');
  const laterCreated = {
    ...snapshot.runs.find(run => run.id === waiting.id), id: 'another-waiting-run', title: '排班确认',
    createdAt: '2026-12-09T09:06:00.000Z', updatedAt: '2026-12-09T09:07:00.000Z',
  };
  const matchingActive = {
    ...laterCreated, id: 'another-running-match', status: 'running', title: '社区活动工作台',
    updatedAt: '2026-12-09T09:19:00.000Z',
  };
  snapshot.runs.unshift(laterCreated, matchingActive);
  const { id: runningId } = data('get-parallel');
  const { id: failedId } = data('get-failed');
  const { id: deliveredId } = data('get-delivered');
  const { id: cancelledId } = snapshot.runs.find(run => run.status === 'cancelled');
  const queued = snapshot.runs.filter(run => run.status === 'queued');
  queued[0].updatedAt = queued[1].updatedAt = '2026-12-09T14:00:00+08:00';
  const { page, calls } = await browserPage(t, input => input.action === 'list' ? success(snapshot) : success(waiting),
    { viewport: { width: 1024, height: 260 } });
  await goto(page);
  const rows = runLinks(page);
  await rows.first().waitFor();
  const queuedIds = queued.map(run => run.id).sort((a, b) => a.localeCompare(b));
  const pendingIds = [waiting.id, laterCreated.id, failedId];
  const activeIds = [matchingActive.id, runningId, ...queuedIds];
  const pastIds = [deliveredId, cancelledId];
  assert.deepEqual(await runIds(page, 'pending'), pendingIds);
  assert.deepEqual(await runIds(page, 'active'), activeIds);
  assert.deepEqual(await runIds(page, 'past'), pastIds);
  assert.deepEqual(await runIds(page), [...pendingIds, ...activeIds, ...pastIds]);
  const order = await rows.allTextContents();
  assert.deepEqual(order.slice(0, 3), [waiting.title, laterCreated.title, '课程资料索引']);
  assert.equal(new Set(order).size, snapshot.runs.length);
  assert.deepEqual(order.filter(name => queued.some(run => run.title === name)),
    queued.sort((a, b) => a.id.localeCompare(b.id)).map(run => run.title));
  assert.deepEqual(calls.map(call => call.action), ['list']);
  const search = page.getByRole('searchbox');
  await search.fill('社区');
  await page.getByLabel('运行状态').selectOption('failed');
  await page.getByText('没有符合条件的运行').waitFor();
  await page.getByRole('button', { name: '清除筛选' }).click();
  assert.equal(await search.inputValue(), '');
  await search.fill('社区');
  await page.getByLabel('运行状态').selectOption('waiting');
  const link = page.getByRole('link', { name: waiting.title });
  await link.waitFor();
  await page.getByRole('link', { name: laterCreated.title }).waitFor({ state: 'hidden' });
  await page.getByRole('link', { name: matchingActive.title }).waitFor({ state: 'hidden' });
  assert.deepEqual(await runIds(page), [waiting.id]);
  await link.focus();
  const scroll = await page.evaluate(() => scrollY);
  assert.ok(scroll > 0, '应从非零滚动位置打开运行');
  await page.keyboard.press('Enter');
  await heading(page, waiting.title).waitFor();
  assert.ok(calls.some(call => call.action === 'get' && call.runId === waiting.id));
  await page.goBack();
  await link.waitFor();
  assert.equal(await search.inputValue(), '社区');
  assert.equal(await page.getByLabel('运行状态').inputValue(), 'waiting');
  assert.equal(await focused(link), true);
  assert.equal(await page.evaluate(() => scrollY), scroll);
});

test('triage-empty-and-reconnect', async t => {
  let value = 'network';
  const { page } = await browserPage(t, () => value);
  await goto(page);
  await page.getByText('无法读取运行列表').waitFor();
  assert.equal(await page.getByText('还没有运行').count(), 0);
  value = fixtures['list-empty'];
  await page.getByRole('button', { name: '重新读取' }).click();
  await page.getByText('还没有运行').waitFor();
  assert.equal(await page.getByRole('link', { name: '新建运行' }).getAttribute('href'), '/?view=new');
  const list = data('list-mixed-offline');
  list.runs = list.runs.filter(run => !['waiting', 'failed'].includes(run.status));
  await refocus(page, 'list', () => { value = success(list); });
  const offlineNotice = page.locator('.notice').filter({ hasText: '执行器离线' });
  await offlineNotice.getByText('执行器离线', { exact: true }).waitFor();
  await offlineNotice.getByText('最近心跳', { exact: false }).waitFor();
  const heartbeat = offlineNotice.locator('time');
  assert.equal(await heartbeat.getAttribute('datetime'), list.worker.lastSeen);
  const heartbeatClock = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(list.worker.lastSeen));
  assert.match(await heartbeat.innerText(), new RegExp(heartbeatClock));
  await page.getByText('暂无待处理').waitFor();
  const sorted = [...list.runs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const cachedActiveIds = sorted.filter(run => ['queued', 'running'].includes(run.status)).map(run => run.id);
  const cachedPastIds = sorted.filter(run => ['completed', 'cancelled'].includes(run.status)).map(run => run.id);
  assert.deepEqual(await runIds(page, 'active'), cachedActiveIds);
  assert.deepEqual(await runIds(page, 'past'), cachedPastIds);
  value = 'network';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.getByText('运行列表刷新失败').waitFor();
  await page.getByText('上次成功读取于', { exact: false }).waitFor();
  await page.getByRole('heading', { name: '运行历史' }).waitFor();
  assert.deepEqual(await runIds(page, 'active'), cachedActiveIds);
  assert.deepEqual(await runIds(page, 'past'), cachedPastIds);
  const recovered = data('list-mixed-online');
  const oldRunning = list.runs.find(run => run.status === 'running');
  const moved = { ...oldRunning, title: '恢复后的验收记录', status: 'completed', currentStage: 'delivery',
    updatedAt: recovered.worker.lastSeen };
  recovered.runs = recovered.runs.filter(run => ![moved.id, cachedPastIds.at(-1)].includes(run.id)).concat(moved);
  value = success(recovered);
  const failedNotice = page.locator('.notice').filter({ hasText: '运行列表刷新失败' });
  await failedNotice.getByRole('button', { name: '重新读取' }).click();
  await page.getByText('执行器在线').waitFor();
  await page.locator('[data-group="past"]').getByRole('link', { name: moved.title }).waitFor();
  await page.getByRole('link', { name: oldRunning.title }).waitFor({ state: 'hidden' });
  assert.deepEqual(await runIds(page, 'active'), cachedActiveIds.filter(id => id !== moved.id));
  assert.deepEqual(await runIds(page, 'past'), [moved.id, ...cachedPastIds.slice(0, -1)]);
  await failedNotice.waitFor({ state: 'hidden' });
});

test('create-new-and-incremental', async t => {
  const starts = new Map();
  for (const mode of ['new', 'incremental']) {
    const fixture = structuredClone(fixtures['start-' + mode]);
    if (mode === 'incremental') {
      fixture.request.models.frontend.model = 'gpt-6.2-sol-ci';
      fixture.body.data.models.frontend.model = fixture.request.models.frontend.model;
    }
    starts.set(mode, { fixture, release: Promise.withResolvers() });
  }
  const saved = new Map();
  const { page, calls } = await browserPage(t, async input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.action === 'get') {
      const run = saved.get(input.runId);
      assert.ok(run, '详情请求须使用创建响应给出的运行编号');
      return success(run);
    }
    assert.equal(input.action, 'start');
    const { fixture, release } = starts.get(input.mode);
    const { requestId, ...submitted } = input;
    assert.match(requestId, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
    assert.deepEqual(submitted, fixture.request);
    await release.promise;
    const run = fixture.body.data;
    saved.set(run.id, run);
    return fixture;
  });
  const project = page.getByLabel('项目名称');
  async function submitOnce(mode) {
    const { fixture, release } = starts.get(mode);
    const pending = page.getByRole('button', { name: '正在启动' });
    const matching = call => call.action === 'start' && call.mode === mode;
    const feedback = page.locator('#operation-feedback[role="status"]');
    const region = await feedback.elementHandle();
    assert.equal(await region.textContent(), '');
    try {
      const arrival = page.waitForRequest(request => request.url().endsWith('/api/control') && matching(request.postDataJSON()));
      await startButton(page).press('Enter');
      await arrival;
      await pending.waitFor();
      assert.equal(await pending.isDisabled(), true);
      const fields = page.locator('.create-panel input, .create-panel textarea, .create-panel select');
      assert.ok(await fields.evaluateAll(inputs => inputs.length > 0 && inputs.every(input => input.matches(':disabled'))));
      await pending.click({ force: true });
      await page.keyboard.press('Enter');
      await page.locator('.create-panel').evaluate(form => form.requestSubmit());
      assert.equal(calls.filter(matching).length, 1);
      assert.equal(new URL(page.url()).search, '?view=new');
    } finally {
      release.resolve();
    }
    const run = fixture.body.data;
    await heading(page, run.title).waitFor();
    await page.locator('.run-heading').getByText('排队中', { exact: true }).waitFor();
    await feedback.getByText('运行已创建', { exact: true }).waitFor();
    assert.equal(await region.evaluate(element => element.isConnected), true);
    assert.equal(new URL(page.url()).searchParams.get('run'), run.id);
    assert.equal(calls.filter(matching).length, 1);
    const get = page.waitForRequest(request => {
      const input = request.postDataJSON();
      return request.url().endsWith('/api/control') && input?.action === 'get' && input.runId === run.id;
    });
    await page.reload();
    await get;
    await heading(page, run.title).waitFor();
  }

  await goto(page);
  await page.getByRole('link', { name: '新建运行' }).click();
  await page.reload();
  await project.fill(fixtures['start-new'].request.title);
  await page.getByLabel('产品构想', { exact: true }).fill(fixtures['start-new'].request.idea);
  await submitOnce('new');

  await goto(page, '/?view=new');
  await page.getByRole('radio', { name: '增量迭代' }).check();
  const params = starts.get('incremental').fixture.request;
  await project.fill(params.title);
  await page.getByLabel('现有仓库路径').fill(params.repoPath);
  await page.getByLabel('本次变更').fill(params.idea);
  await page.getByRole('checkbox', { name: '移动端' }).uncheck();
  await page.getByText('高级设置', { exact: true }).click();
  await page.getByLabel('前端实现的模型').fill(params.models.frontend.model);
  await page.getByLabel('前端实现的推理强度').selectOption('high');
  await page.getByLabel('最多自动修复轮数').fill('0');
  await submitOnce('incremental');
  assert.deepEqual(calls.filter(call => call.action === 'start').map(call => call.mode), ['new', 'incremental']);
});

test('create-validation-and-uncertain-response', async t => {
  let response = failure(400, '服务拒绝此表单。');
  const snapshot = workbench();
  const { page, calls } = await browserPage(t, input => {
    if (input.action === 'list') return success(snapshot);
    if (response === 'network') {
      const { id, mode, platforms, status, createdAt, updatedAt, currentStage } = data('start-incremental');
      snapshot.runs.push({ id, title: input.title, mode, platforms, status, createdAt, updatedAt, currentStage });
    }
    return response;
  });
  const project = page.getByLabel('项目名称');
  const repository = page.getByLabel('现有仓库路径');
  const idea = page.getByLabel('本次变更');
  const web = page.getByRole('checkbox', { name: 'Web' });
  const mobile = page.getByRole('checkbox', { name: '移动端' });
  const incremental = page.getByRole('radio', { name: '增量迭代' });
  const buildModel = page.getByLabel('前端实现的模型');
  const buildEffort = page.getByLabel('前端实现的推理强度');
  const repairs = page.getByLabel('最多自动修复轮数');
  const draft = {
    action: 'start', title: '表单校验', mode: 'incremental', platforms: ['web'],
    repoPath: '/srv/fixtures/repo', idea: '保留草稿并显示校验错误。',
    maxRepairs: 3, models: { frontend: { model: 'fixture-model', effort: 'high' } },
  };
  async function assertDraft() {
    assert.equal(new URL(page.url()).search, '?view=new');
    assert.equal(await project.inputValue(), draft.title);
    assert.equal(await repository.inputValue(), draft.repoPath);
    assert.equal(await idea.inputValue(), draft.idea);
    assert.equal(await incremental.isChecked(), true);
    assert.equal(await web.isChecked(), true);
    assert.equal(await mobile.isChecked(), false);
    assert.equal(await page.locator('details.advanced').evaluate(element => element.open), true);
    assert.equal(await repairs.isVisible(), true);
    assert.equal(await repairs.inputValue(), String(draft.maxRepairs));
    assert.equal(await buildModel.inputValue(), draft.models.frontend.model);
    assert.equal(await buildEffort.inputValue(), draft.models.frontend.effort);
  }

  await goto(page, '/?view=new');
  await startButton(page).click();
  assert.equal(await focused(project), true);
  await incremental.check();
  await project.fill(draft.title);
  await idea.fill(draft.idea);
  await repository.fill('relative/path');
  await startButton(page).click();
  const pathError = page.getByRole('alert').filter({ hasText: /^请输入执行器上的 Git 仓库绝对路径。$/ });
  const platformError = page.getByText('请至少选择一个目标平台。', { exact: true });
  await pathError.waitFor();
  assert.equal(await platformError.count(), 0);
  assert.equal(await focused(repository), true);
  assert.equal(await repository.getAttribute('aria-invalid'), 'true');
  assert.equal(calls.filter(call => call.action === 'start').length, 0);

  await repository.fill(draft.repoPath);
  await web.uncheck();
  await mobile.uncheck();
  await startButton(page).click();
  await platformError.waitFor();
  assert.equal(await pathError.count(), 0);
  assert.equal(await focused(web), true);
  assert.equal(await web.getAttribute('aria-invalid'), 'true');
  assert.equal(await mobile.getAttribute('aria-invalid'), 'true');
  assert.equal(calls.filter(call => call.action === 'start').length, 0);

  await web.check();
  await page.getByText('高级设置', { exact: true }).click();
  await buildModel.fill(draft.models.frontend.model);
  await buildEffort.selectOption(draft.models.frontend.effort);
  await repairs.fill(String(draft.maxRepairs));
  await startButton(page).click();
  await page.getByText('服务拒绝此表单。').waitFor();
  await assertDraft();
  const firstStart = calls.find(call => call.action === 'start');
  const { requestId, ...submitted } = firstStart;
  assert.match(requestId, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
  assert.deepEqual(submitted, draft);
  response = 'network';
  await startButton(page).click();
  await page.getByText('启动结果未知', { exact: false }).waitFor();
  await assertDraft();
  assert.deepEqual(calls.filter(call => call.action === 'start'), [firstStart, firstStart]);
  await page.getByRole('link', { name: '返回工作台' }).click();
  await heading(page, '运行工作台').waitFor();
  await page.getByRole('link', { name: '表单校验' }).waitFor();
  assert.equal(calls.filter(call => call.action === 'start').length, 2);
});

test('create-validation-and-uncertain-response · recover the persisted run using the same request ID', async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-start-replay-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const controller = createController(createStore({ home, url: '', key: '' }));
  const submissions = [];
  const { page } = await browserPage(t, async input => {
    const result = await dispatchControl(controller, input);
    if (input.action === 'start') {
      submissions.push({ requestId: input.requestId, runId: result.id });
      // Simulate losing two responses after their operations were committed by the real controller.
      if (submissions.length <= 2) return 'network';
    }
    return success(result);
  });
  const first = '可恢复的启动请求';
  const second = '修改后的独立启动请求';
  const idea = '在实际控制器提交后断开响应，再从草稿继续。';
  const project = page.getByLabel('项目名称');
  const ideaInput = page.getByLabel('产品构想', { exact: true });
  const newRun = page.getByRole('link', { name: '新建运行' });
  const unknown = page.getByText('启动结果未知', { exact: false });
  await goto(page, '/?view=new');
  await project.fill(first);
  await ideaInput.fill(idea);
  await startButton(page).click();
  await unknown.waitFor();
  await page.reload();
  await page.getByRole('button', { name: '恢复上次提交' }).waitFor();
  assert.equal(await project.inputValue(), first);
  assert.equal(await ideaInput.inputValue(), idea);
  await page.getByRole('link', { name: '返回工作台' }).click();
  await page.getByRole('link', { name: first }).waitFor();
  await newRun.click();
  assert.equal(await project.inputValue(), first);
  assert.equal(await ideaInput.inputValue(), idea);
  await project.fill(second);
  await startButton(page).click();
  await unknown.waitFor();

  await page.reload();
  await page.getByRole('button', { name: '恢复上次提交' }).waitFor();
  assert.equal(await project.inputValue(), second);
  await page.getByRole('button', { name: '恢复上次提交' }).click();
  await heading(page, second).waitFor();
  assert.deepEqual(submissions[2], submissions[1]);
  await page.goto(staticServer.url + '/?view=new');
  assert.equal(await project.inputValue(), first);
  await page.getByRole('button', { name: '恢复上次提交' }).click();
  await heading(page, first).waitFor();
  assert.notEqual(submissions[0].requestId, submissions[1].requestId);
  assert.notEqual(submissions[0].runId, submissions[1].runId);
  assert.deepEqual(submissions[3], submissions[0]);
  assert.equal(new URL(page.url()).searchParams.get('run'), submissions[0].runId);
  assert.equal((await controller.list()).runs.length, 2);

  await page.getByRole('link', { name: '返回工作台' }).click();
  await newRun.click();
  await project.fill(first);
  await ideaInput.fill(idea);
  await startButton(page).click();
  await heading(page, first).waitFor();
  assert.notEqual(submissions[4].requestId, submissions[0].requestId);
  assert.notEqual(submissions[4].runId, submissions[0].runId);
  assert.equal((await controller.list()).runs.length, 3);
});

test('answer-round-during-refresh', async t => {
  let run = data('get-waiting');
  let conflict = true;
  const submission = fixtures['answer-current-round'];
  const [audience, deadline] = submission.request.answers;
  const releaseAnswer = Promise.withResolvers();
  const { page, calls } = await browserPage(t, async request => {
    if (request.action === 'list') return fixtures['list-mixed-online'];
    if (request.action === 'get') return success(run);
    assert.equal(request.action, 'answer');
    if (conflict) {
      conflict = false;
      assert.equal(request.expectedRound, run.conversation.length);
      run = {
        ...run,
        conversation: [...run.conversation, { questions: run.questions, answers: request.answers }],
        questions: run.questions.map(q => ({ ...q, text: q.text + '（更新）' })),
      };
      return fixtures['answer-round-ended'];
    }
    assert.deepEqual(request, { ...submission.request, expectedRound: run.conversation.length });
    await releaseAnswer.promise;
    run = data('answer-current-round');
    return success(run);
  });
  await goto(page, runHref(run));
  const first = page.getByLabel(run.questions[0].text, { exact: true });
  await first.fill('草稿已保留');
  await first.evaluate(field => field.setSelectionRange(0, 2));
  const refreshedSummary = '已重新读取当前澄清轮次。';
  await refocus(page, 'get', () => { run.stages.discovery.summary = refreshedSummary; });
  await evidence(page).getByText(refreshedSummary, { exact: true }).waitFor();
  assert.equal(await first.inputValue(), '草稿已保留');
  assert.equal(await focused(first), true);
  assert.deepEqual(await first.evaluate(field => [field.selectionStart, field.selectionEnd]), [0, 2]);
  const send = page.getByRole('button', { name: '提交回答并继续' });
  await send.click();
  await page.getByText('请输入 1–6000 个字符的回答。').waitFor();
  assert.equal(calls.filter(call => call.action === 'answer').length, 0);
  await page.locator('#answer-1').fill('活动开始前一天');
  await send.click();
  await page.getByText('请在刷新后核对最新状态。', { exact: false }).waitFor();
  await page.getByLabel(run.questions[0].text, { exact: true }).waitFor();
  assert.equal(await page.locator('#answer-0').inputValue(), '');
  await page.locator('#answer-0').fill(audience.answer);
  await page.locator('#answer-1').fill(deadline.answer);
  await send.click();
  try {
    await page.getByRole('button', { name: '正在提交' }).waitFor();
    assert.equal(await page.locator('#answer-0').isEditable(), false);
    assert.equal(await page.locator('#answer-1').inputValue(), deadline.answer);
  } finally {
    releaseAnswer.resolve();
  }
  await page.getByText('回答已提交', { exact: true }).waitFor();
  await page.locator('.run-heading').getByText('排队中', { exact: true }).waitFor();
  assert.equal(await send.count(), 0);
  await page.getByText('运行信息', { exact: true }).click();
  await page.locator('.run-info .qa').first().waitFor();
  assert.deepEqual(await page.locator('.run-info .qa p').allTextContents(), [audience.answer, deadline.answer]);
});

test('save-stage-models', async t => {
  let run = data('get-waiting');
  let conflict = false;
  const requested = fixtures['save-models'].request.models;
  const saved = {
    frontend: { model: 'saved-frontend-fixture', effort: 'max' },
    verify: { model: 'saved-verifier-fixture', effort: 'low' },
  };
  const { page, calls } = await browserPage(t, input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    assert.equal(input.runId, run.id);
    if (input.action === 'get') return success(run);
    assert.equal(input.action, 'models');
    if (conflict) {
      run = { ...run, status: 'completed' };
      return fixtures['models-terminal'];
    }
    run = { ...run, models: Object.keys(input.changes).length ? saved : {} };
    return success(run);
  });
  await goto(page, runHref(run));
  await page.locator('.run-heading').getByText('待回答', { exact: true }).waitFor();
  await page.getByText('阶段模型', { exact: true }).click();
  const save = page.getByRole('button', { name: '保存模型配置' });
  const frontendModel = page.getByLabel('前端实现的模型');
  const frontendEffort = page.getByLabel('前端实现的推理强度');
  const verifyModel = page.getByLabel('端到端验证的模型');
  const verifyEffort = page.getByLabel('端到端验证的推理强度');
  await frontendEffort.selectOption(requested.frontend.effort);
  await verifyEffort.selectOption(requested.verify.effort);
  await save.click();
  await page.getByText('模型配置已保存', { exact: true }).waitFor();
  assert.deepEqual(calls.find(call => call.action === 'models'), { action: 'models', runId: run.id, changes: requested, expectedModels: {} });
  await frontendModel.and(page.locator(`[value="${saved.frontend.model}"]`)).waitFor();
  assert.equal(await frontendModel.inputValue(), saved.frontend.model);
  assert.equal(await frontendEffort.inputValue(), saved.frontend.effort);
  assert.equal(await verifyModel.inputValue(), saved.verify.model);
  assert.equal(await verifyEffort.inputValue(), saved.verify.effort);

  await frontendEffort.selectOption('');
  await frontendModel.fill('');
  await verifyEffort.selectOption('');
  await verifyModel.fill('');
  await save.click();
  await page.getByText('模型配置已保存', { exact: true }).waitFor();
  assert.deepEqual(calls.filter(call => call.action === 'models')[1], { action: 'models', runId: run.id, changes: {}, expectedModels: saved });
  await page.reload();
  await page.getByText('阶段模型', { exact: true }).click();
  assert.deepEqual(await Promise.all([frontendModel, frontendEffort, verifyModel, verifyEffort].map(field => field.inputValue())),
    ['', '', '', '']);
  for (const field of [frontendModel, verifyModel]) {
    assert.equal(await field.getAttribute('placeholder'), workbench().defaultModel.model);
  }
  conflict = true;
  await save.click();
  await page.locator('.run-heading').getByText('已交付', { exact: true }).waitFor();
  assert.equal(await save.count(), 0);
});

test('retry-and-confirm-cancel', async t => {
  let failed = data('get-failed');
  let concurrent = data('get-reverifying');
  const checkpoint = failed.checkpoint;
  const retained = failed.artifacts.find(artifact => artifact.stage === 'verify');
  const { page, calls } = await browserPage(t, input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.runId === concurrent.id) {
      if (input.action === 'get') return success(concurrent);
      assert.equal(input.action, 'cancel');
      concurrent = { ...data('get-delivered'), id: concurrent.id, title: concurrent.title };
      return fixtures['cancel-terminal'];
    }
    assert.equal(input.runId, failed.id);
    if (input.action === 'get') return success(failed);
    if (input.action === 'retry') {
      assert.deepEqual(input, fixtures['retry-failed'].request);
      failed = data('retry-failed');
      return success(failed);
    }
    if (input.action === 'artifact') {
      assert.equal(input.artifactId, retained.id);
      return fixtures['artifact-verification'];
    }
    assert.equal(input.action, 'cancel');
    failed = { ...failed, status: 'cancelled' };
    return success(failed);
  });
  await goto(page, runHref(failed));
  await page.getByRole('button', { name: '重新验收', exact: true }).click();
  await page.getByText('运行已重新排队').waitFor();
  await page.locator('.run-heading').getByText('排队中', { exact: true }).waitFor();
  await page.getByText('运行信息', { exact: true }).click();
  await page.locator('.run-info').getByText(checkpoint, { exact: true }).waitFor();
  const artifactRow = evidence(page).getByRole('listitem').filter({ hasText: retained.path });
  await artifactRow.getByText(retained.label, { exact: true }).waitFor();
  await artifactRow.getByRole('button', { name: '预览' }).waitFor();
  const trigger = page.getByRole('button', { name: '取消运行', exact: true });
  await trigger.click();
  const modal = page.getByRole('dialog');
  assert.equal(await focused(modal.getByRole('button', { name: '继续运行' })), true);
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  assert.equal(await focused(trigger), true);
  assert.equal(calls.filter(call => call.action === 'cancel').length, 0);
  await trigger.click();
  await modal.getByRole('button', { name: '取消运行' }).click();
  await page.getByText('运行已取消', { exact: true }).waitFor();
  await page.locator('.run-heading').getByText('已取消', { exact: true }).waitFor();
  assert.equal(await trigger.count(), 0);
  await artifactRow.getByText(retained.label, { exact: true }).waitFor();
  await artifactRow.getByRole('button', { name: '预览' }).click();
  const preview = artifactRow.locator('pre');
  await preview.waitFor();
  assert.equal(await preview.textContent(), data('artifact-verification').content);
  assert.equal(await page.locator('.run-info').getByText(checkpoint, { exact: true }).textContent(), checkpoint);
  assert.equal(new URL(page.url()).searchParams.get('run'), failed.id);

  await page.getByRole('link', { name: '返回工作台' }).click();
  await page.getByRole('link', { name: concurrent.title }).click();
  await page.locator('.run-heading').getByText('运行中', { exact: true }).waitFor();
  await trigger.click();
  await modal.getByRole('button', { name: '取消运行' }).click();
  await page.getByText('请在刷新后核对最新状态。', { exact: false }).waitFor();
  await page.locator('.run-heading').getByText('已交付', { exact: true }).waitFor();
  assert.equal(await page.locator('.run-heading').getByText('已取消', { exact: true }).count(), 0);
  assert.equal(await page.getByText('运行已取消', { exact: true }).count(), 0);
  assert.equal(await trigger.count(), 0);
  assert.equal(new URL(page.url()).searchParams.get('run'), concurrent.id);
  assert.deepEqual(calls.filter(call => call.action === 'cancel'), [
    { action: 'cancel', runId: failed.id },
    { action: 'cancel', runId: concurrent.id },
  ]);
});

test('open-deep-links-and-missing-run', async t => {
  const delivered = data('get-delivered');
  const waiting = data('get-waiting');
  let delayed;
  const { page, context, calls } = await browserPage(t, async input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.runId === delivered.id) return success(delivered);
    if (input.runId === waiting.id) {
      if (delayed) await delayed.promise;
      return success(waiting);
    }
    return fixtures['unknown-run'];
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await goto(page, runHref(delivered) + '#run=' + waiting.id);
  await heading(page, waiting.title).waitFor();
  assert.equal(new URL(page.url()).hash, '');
  await page.getByRole('button', { name: '复制运行链接' }).click();
  await page.getByText('已复制运行链接', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), staticServer.url + runHref(waiting));
  await goto(page, '/#run=' + delivered.id);
  await heading(page, delivered.title).waitFor();
  await goto(page, '/?run=missing-run');
  await page.getByText('找不到该运行', { exact: true }).first().waitFor();
  await page.getByRole('link', { name: '返回工作台' }).click();
  delayed = Promise.withResolvers();
  const stale = page.waitForRequest(request => {
    const input = request.postDataJSON();
    return request.url().endsWith('/api/control') && input?.action === 'get' && input.runId === waiting.id;
  });
  try {
    await page.getByRole('link', { name: waiting.title }).click();
    const staleRequest = await stale;
    const aborted = page.waitForEvent('requestfailed', { predicate: request => request === staleRequest });
    await page.getByText('正在读取运行', { exact: true }).waitFor();
    await page.getByRole('link', { name: '返回工作台' }).click();
    await page.getByRole('link', { name: delivered.title }).click();
    await heading(page, delivered.title).waitFor();
    await aborted;
    delayed.resolve();
    assert.equal(await staleRequest.response(), null);
    assert.equal(new URL(page.url()).searchParams.get('run'), delivered.id);
    await stage(page, 'design').click();
    await evidence(page).getByRole('heading', { name: '设计系统' }).waitFor();
    const design = delivered.artifacts.find(artifact => artifact.stage === 'design');
    await evidence(page).getByText(design.label, { exact: true }).waitFor();
    assert.equal(await evidence(page).getByRole('tab', { name: '产物' }).getAttribute('aria-selected'), 'true');
    assert.equal(await heading(page, waiting.title).count(), 0);
    assert.equal(await heading(page, delivered.title).count(), 1);
    assert.equal(new URL(page.url()).searchParams.get('run'), delivered.id);
  } finally {
    delayed.resolve();
  }
  assert.ok(calls.some(call => call.action === 'get' && call.runId === 'missing-run'));
});

test('inspect-parallel-repair-delivery', async t => {
  let run = data('get-parallel');
  run.stages.frontend.status = 'running';
  const completed = data('get-delivered');
  completed.verification.attempt = 2;
  completed.verification.recordedAt = '2026-12-09T09:36:00.000Z';
  completed.verification.at = completed.verification.recordedAt;
  completed.artifacts.find(item => item.stage === 'verify').createdAt = completed.verification.recordedAt;
  const { page, context } = await browserPage(t, input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.action === 'artifact') {
      assert.deepEqual(input, { action: 'artifact', runId: run.id, artifactId: run.artifacts.find(item => item.stage === 'verify').id });
      return success({ ...data('artifact-verification'), content: JSON.stringify(run.verification, null, 2) });
    }
    return success(run);
  },
    { viewport: { width: 1440, height: 1000 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await goto(page, runHref(run));
  await page.getByText('并行实现', { exact: true }).waitFor();
  for (const id of ['frontend', 'backend']) assert.match(await stage(page, id).innerText(), /运行中/);
  await stage(page, 'frontend').click();
  await page.getByRole('tab', { name: '阶段日志' }).click();
  await evidence(page).getByRole('tabpanel').getByText('表单和页面已实现。').waitFor();
  assert.equal(await evidence(page).getByRole('tabpanel').getByText('正在校验写入权限。').count(), 0);
  await refocus(page, 'get', () => { run = data('get-parallel'); });
  await stage(page, 'frontend').getByText('已完成', { exact: true }).waitFor();
  assert.match(await stage(page, 'frontend').innerText(), /已完成/);
  assert.match(await stage(page, 'backend').innerText(), /当前执行/);
  assert.equal(await stage(page, 'frontend').getAttribute('aria-pressed'), 'true');
  const activity = page.getByRole('tab', { name: '全部动态' });
  await activity.click();
  await evidence(page).getByRole('tabpanel').getByText('正在校验写入权限。').waitFor();
  await refocus(page, 'get', () => {
    run.currentStage = 'integration';
    run.stages.backend.status = 'succeeded';
    run.stages.integration.status = 'running';
  });
  await stage(page, 'integration').getByText('当前执行', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('[data-stage]').evaluateAll(nodes => nodes.map(node => node.dataset.stage)
    .filter(id => ['frontend', 'backend', 'integration'].includes(id))), ['frontend', 'backend', 'integration']);
  assert.match(await stage(page, 'integration').innerText(), /当前执行/);
  assert.equal(await stage(page, 'frontend').getAttribute('aria-pressed'), 'true');
  assert.equal(await activity.getAttribute('aria-selected'), 'true');
  assert.equal(await focused(activity), true);
  await refocus(page, 'get', () => {
    run = { ...data('get-failed'), id: run.id, title: run.title };
  });
  await page.getByRole('heading', { name: '端到端验证失败' }).waitFor();
  await refocus(page, 'get', () => {
    run = { ...data('get-reverifying'), currentStage: 'debug' };
    run.stages.verify.status = 'failed';
    run.stages.debug.status = 'running';
  });
  await stage(page, 'debug').getByText('当前执行', { exact: true }).waitFor();
  await stage(page, 'verify').click();
  await page.getByText('修复中', { exact: true }).waitFor();
  await refocus(page, 'get', () => { run = data('get-reverifying'); });
  await page.getByText('上次验收', { exact: true }).waitFor();
  await page.getByText('复验中', { exact: true }).waitFor();
  await page.getByRole('button', { name: '查看验收报告' }).click();
  const artifact = evidence(page).getByRole('button', { name: '预览' });
  await artifact.waitFor();
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-artifact'));
  await artifact.press('Enter');
  const report = evidence(page).locator('pre');
  await report.waitFor();
  const oldReport = JSON.parse(await report.textContent());
  assert.deepEqual(oldReport, run.verification);
  assert.equal(oldReport.passed, false);
  const summary = page.getByRole('region', { name: '验收结果' });
  assert.equal(await summary.locator('time').getAttribute('datetime'), oldReport.recordedAt);
  await refocus(page, 'get', () => { run = { ...completed, id: run.id }; });
  await page.getByText('验收通过', { exact: true }).waitFor();
  await page.locator('.run-heading').getByText('已交付', { exact: true }).waitFor();
  await artifact.press('Enter');
  await report.waitFor();
  const newReport = JSON.parse(await report.textContent());
  assert.deepEqual(newReport, run.verification);
  assert.equal(newReport.passed, true);
  assert.equal(newReport.attempt, oldReport.attempt + 1);
  assert.equal(await summary.locator('time').getAttribute('datetime'), newReport.recordedAt);
  await page.getByText('运行信息', { exact: true }).click();
  for (const [label, value] of [['工作区路径', run.workspace], ['Git 检查点', run.checkpoint], ['交付提交', run.deliveryCommit]]) {
    await page.getByRole('button', { name: '复制' + label, exact: true }).click();
    await page.getByText('已复制' + label, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), value);
  }
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  });
  await page.getByRole('button', { name: '复制Git 检查点' }).click();
  await page.getByText('请手动复制Git 检查点').waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Git 检查点' }).inputValue(), run.checkpoint);
});

for (const width of [1440, 390]) {
  test(`retry-and-confirm-cancel · exhausted repair recovery at ${width}px`, async t => {
    let run = data('get-failed');
    run.title = '课程资料索引的长标题用于验收恢复和窄屏视觉检查';
    run.repairCount = run.maxRepairs = 3;
    const startedAt = '2026-12-09T09:30:00.000Z';
    const finishedAt = '2026-12-09T09:33:00.000Z';
    const duplicated = '终止验收的详细摘要应只出现一次。'.repeat(32);
    const blocker = '清除筛选按钮需要同时恢复状态筛选并重新显示排除的运行。';
    run.error = duplicated;
    run.stages.verify = { ...run.stages.verify, attempt: 18, startedAt, finishedAt, summary: duplicated };
    run.verification = {
      passed: false, stageAttempt: 18, at: finishedAt, summary: duplicated,
      evidence: Array.from({ length: 8 }, (_, index) => ({ id: `check-${index}`, passed: true })),
      review: { findings: Array.from({ length: 7 }, (_, index) => ({
        criterionId: `case-${index}`, message: index ? '断网后应该保留相关历史运行、显示最后心跳并提供恢复方式。'.repeat(3) : blocker,
      })) },
    };
    const older = { ...run.artifacts.find(file => file.stage === 'verify'), id: 'old-report', createdAt: startedAt };
    const latest = { ...older, id: 'new-report', createdAt: finishedAt };
    // Out-of-order entries must still resolve to the latest timestamp.
    run.artifacts = [latest, ...Array.from({ length: 16 }, (_, index) => ({ ...older, id: `old-report-${index}` }))];
    const report = JSON.stringify(run.verification, null, 2);
    const { page, calls } = await browserPage(t, input => {
      if (input.action === 'list') return fixtures['list-mixed-online'];
      if (input.action === 'get') return success(run);
      if (input.action === 'artifact') return success({ ...data('artifact-verification'), content: report });
      assert.deepEqual(input, { action: 'retry', runId: run.id, continueRepair: true, expectedVerifyAttempt: 18 });
      run = { ...run, status: 'queued', currentStage: 'debug', maxRepairs: 4 };
      return success(run);
    }, { viewport: { width, height: width === 390 ? 844 : 900 }, hasTouch: width === 390 });
    await goto(page, runHref(run));
    const panel = page.getByRole('region', { name: '端到端验证失败' });
    const issues = panel.getByRole('list', { name: '验收阻塞项' });
    await issues.getByText(blocker).waitFor();
    const reportButton = panel.getByRole('button', { name: '查看最新验收报告' });
    const recover = panel.getByRole('button', { name: '增加 1 轮并继续修复' });
    const reverify = panel.getByRole('button', { name: '重新验收' });
    for (const item of [issues, reportButton, recover, reverify]) {
      assert.ok(await item.evaluate(element => {
        const box = element.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      }), '关键恢复信息应位于首屏');
    }
    assert.equal(await issues.getByRole('listitem').count(), 2);
    assert.ok(await panel.getByText('7 项阻塞', { exact: true }).isVisible());
    assert.ok(await panel.getByText('8/8 条命令通过', { exact: true }).isVisible());
    assert.ok(await panel.getByText('修复额度已用完 · 3/3', { exact: true }).isVisible());
    assert.equal(await page.getByText(duplicated, { exact: true }).count(), 0);
    assert.equal(calls.filter(input => input.action === 'artifact').length, 0);
    await noOverflow(page);
    await screenshot(page, `failed-recovery-${width}.png`);

    await page.getByRole('tab', { name: '阶段日志' }).click();
    await reportButton.click();
    const artifact = evidence(page).locator(`[data-artifact="${latest.id}"]`);
    await evidence(page).locator('pre').waitFor();
    assert.equal(await artifact.getAttribute('aria-expanded'), 'true');
    await page.waitForFunction(id => document.activeElement?.getAttribute('data-artifact') === id, latest.id);
    assert.equal(await evidence(page).locator('.artifact').first().locator('[data-artifact]').getAttribute('data-artifact'), latest.id);
    assert.deepEqual(calls.filter(input => input.action === 'artifact').map(input => input.artifactId), [latest.id]);
    assert.equal(await evidence(page).locator('pre').textContent(), report);
    await recover.click();
    await page.locator('.run-heading').getByText('排队中', { exact: true }).waitFor();
    assert.equal(await panel.count(), 0);
    assert.equal(calls.filter(input => input.action === 'retry').length, 1);
  });
}

test('retry-and-confirm-cancel · no artifact keeps extended diagnostics below the next action', async t => {
  const run = data('get-failed');
  run.artifacts = [];
  run.verification.review = { findings: Array.from({ length: 12 }, (_, index) => ({
    criterionId: `check-${index}`, message: `阻塞 ${index + 1} ${'多轮验收诊断内容'.repeat(33)}`,
  })) };
  const { page } = await browserPage(t, input => input.action === 'list' ? fixtures['list-mixed-online'] : success(run),
    { viewport: { width: 390, height: 844 }, hasTouch: true });
  await goto(page, runHref(run));
  const panel = page.getByRole('region', { name: '端到端验证失败' });
  const recover = panel.getByRole('button', { name: '增加 1 轮并继续修复' });
  await recover.waitFor();
  assert.ok(await recover.evaluate(element => element.getBoundingClientRect().bottom <= innerHeight));
  assert.equal(await panel.getByRole('button', { name: '查看最新验收报告' }).count(), 0);
  assert.equal(await panel.getByRole('list', { name: '验收阻塞项', exact: true }).getByRole('listitem').count(), 2);
  const summary = panel.getByText('查看完整诊断', { exact: true });
  await summary.click();
  const all = panel.getByRole('list', { name: '完整验收阻塞项' });
  assert.equal(await all.getByRole('listitem').count(), 12);
  assert.ok(await all.getByText(/^阻塞 12 /).isVisible());
});

test('retry-and-confirm-cancel · infrastructure failure and stale report only offer re-verification', async t => {
  let run = data('get-failed');
  run.repairCount = run.maxRepairs = 3;
  run.stages.verify.attempt = 4;
  run.verification = {
    ...run.verification, infrastructure: true, stageAttempt: 4,
    evidence: [{ id: 'web-e2e', passed: false }],
  };
  const { page, calls } = await browserPage(t, input => input.action === 'list' ? fixtures['list-mixed-online'] : success(run));
  await goto(page, runHref(run));
  const panel = page.getByRole('region', { name: '端到端验证失败' });
  await panel.getByText('web-e2e').waitFor();
  assert.ok(await panel.getByText('执行环境异常').isVisible());
  assert.ok(await panel.getByRole('button', { name: '重新验收' }).isVisible());
  assert.equal(await panel.getByRole('button', { name: /继续修复/ }).count(), 0);
  await refocus(page, 'get', () => {
    run = { ...run, error: '本次验收未能启动。', verification: { ...run.verification, infrastructure: false, stageAttempt: 3 } };
  });
  await panel.getByText('本次验收未能启动。').filter({ visible: true }).waitFor();
  assert.equal(await panel.getByText('web-e2e').count(), 0);
  assert.equal(await panel.getByRole('button', { name: /继续修复/ }).count(), 0);
  await panel.getByRole('button', { name: '查看上次验收报告' }).waitFor();
  await panel.getByRole('button', { name: '重新验收' }).click();
  assert.deepEqual(calls.filter(input => input.action === 'retry'), [{ action: 'retry', runId: run.id, expectedVerifyAttempt: 4 }]);
});

test('inspect-download-and-artifact-errors', async t => {
  const run = data('get-delivered');
  const mark = fixtures['artifact-markdown'];
  const png = fixtures['artifact-png'];
  let outcome;
  let deferred;
  const { page, calls } = await browserPage(t, async input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.action === 'get') return success(run);
    assert.equal(input.action, 'artifact');
    assert.equal(input.runId, run.id);
    if (deferred) await deferred.promise;
    return outcome || (input.artifactId === png.request.artifactId ? png : mark);
  }, { viewport: { width: 1440, height: 1000 } });
  await goto(page, runHref(run));
  await page.getByText('这个阶段还没有产物').waitFor();
  await stage(page, 'design').click();
  await evidence(page).getByRole('tab', { name: '阶段日志' }).click();
  await evidence(page).getByText('暂无阶段日志').waitFor();
  await evidence(page).getByRole('tab', { name: '产物' }).click();
  assert.equal(calls.filter(call => call.action === 'artifact').length, 0);
  const open = () => evidence(page).getByRole('button', { name: '预览', exact: true }).click();
  await open();
  await evidence(page).locator('pre').waitFor();
  assert.deepEqual(calls.find(call => call.action === 'artifact'), mark.request);
  assert.equal(await evidence(page).locator('pre').textContent(), mark.body.data.content);
  await stage(page, 'prototype').click();
  await open();
  const image = evidence(page).locator('img');
  await image.waitFor();
  await page.waitForFunction(() => document.querySelector('img')?.naturalWidth > 0);
  assert.deepEqual(calls.filter(call => call.action === 'artifact').at(-1), png.request);
  const download = page.waitForEvent('download');
  await evidence(page).getByRole('button', { name: /^下载/ }).click();
  const result = await download;
  assert.equal(result.suggestedFilename(), png.body.data.filename);
  assert.deepEqual(await readFile(await result.path()), Buffer.from(png.body.data.content, 'base64'));
  const errors = [
    [fixtures['artifact-file-unavailable'], fixtures['artifact-file-unavailable'].body.error],
    [failure(413, '内容超过大小上限。'), '内容超过大小上限。'],
    ['network', '无法连接控制服务，请检查网络。'],
  ];
  for (const [response, message] of errors) {
    await stage(page, 'design').click();
    outcome = response;
    await open();
    await evidence(page).getByText(message, { exact: true }).waitFor();
    if (response === 'network') {
      outcome = undefined;
      await evidence(page).getByRole('button', { name: '重新读取产物' }).click();
      await evidence(page).locator('pre').waitFor();
      assert.equal(await evidence(page).locator('pre').textContent(), mark.body.data.content);
    }
    await evidence(page).getByRole('button', { name: '关闭预览' }).click();
  }
  outcome = undefined;
  deferred = Promise.withResolvers();
  await open();
  await evidence(page).getByText('正在读取产物').waitFor();
  await stage(page, 'delivery').click();
  deferred.resolve();
  await page.getByText('这个阶段还没有产物').waitFor();
  assert.equal(await evidence(page).locator('pre').count(), 0);
});

test('artifact-inert-preview', async t => {
  const run = data('get-delivered');
  const html = '<p id="preview-sentinel">纯文本预览</p><script>window.previewSentinel = true</script><img src="/preview-sentinel">';
  let response = success({ mime: 'text/html', filename: 'probe.html', encoding: 'utf8', content: html });
  const { page } = await browserPage(t, input => input.action === 'list' ? fixtures['list-mixed-online']
    : input.action === 'get' ? success(run) : response, { viewport: { width: 1440, height: 1000 } });
  const requests = [];
  page.on('request', req => requests.push(req.url()));
  await goto(page, runHref(run));
  await stage(page, 'design').click();
  await evidence(page).getByRole('button', { name: '预览' }).click();
  assert.equal(await evidence(page).locator('pre').textContent(), html);
  assert.equal(await page.locator('#preview-sentinel').count(), 0);
  assert.equal(await page.evaluate(() => window.previewSentinel), undefined);
  assert.ok(requests.every(url => !url.endsWith('/preview-sentinel')));
  await evidence(page).getByRole('button', { name: '关闭预览' }).click();
  response = success({ mime: 'image/svg+xml', filename: 'probe.svg', encoding: 'base64', content: Buffer.from('<svg/>').toString('base64') });
  await evidence(page).getByRole('button', { name: '预览' }).click();
  await page.getByText('请下载此文件以查看。').waitFor();
  assert.equal(await evidence(page).locator('img').count(), 0);
  await evidence(page).getByRole('button', { name: '关闭预览' }).click();
  response = fixtures['artifact-other-run'];
  await evidence(page).getByRole('button', { name: '预览' }).click();
  await page.getByText(response.body.error, { exact: true }).waitFor();
  assert.equal(await evidence(page).locator('pre').count(), 0);
});

test('auth-denial-and-recovery', async t => {
  const probe = 'browser-fixture-token';
  let authorized = false;
  let detailDenied;
  let artifactDenied = false;
  let delayedArtifact;
  const run = data('get-waiting');
  run.artifacts = [{ ...data('get-delivered').artifacts[0], stage: 'discovery' }];
  const { page, context } = await browserPage(t, async (input, headers) => {
    assert.ok(!JSON.stringify(input).includes(probe));
    if (!authorized || headers.authorization !== 'Bearer ' + probe) return fixtures['auth-required'];
    if (input.action === 'get' && detailDenied) return detailDenied;
    if (input.action === 'artifact' && artifactDenied) return fixtures['origin-forbidden'];
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.action === 'get') return success(run);
    if (delayedArtifact) await delayedArtifact.promise;
    return fixtures['artifact-markdown'];
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await goto(page, runHref(run));
  const token = page.getByLabel('访问令牌');
  await token.fill('wrong-fixture-token');
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.getByText('访问令牌无效或已失效，请重新输入。').waitFor();
  authorized = true;
  await token.fill(probe);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await heading(page, run.title).waitFor();
  await page.getByRole('button', { name: '复制运行链接' }).click();
  await page.getByText('已复制运行链接', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), staticServer.url + runHref(run));
  assert.equal(await page.evaluate(() => localStorage.getItem('appfoundry.operator-token')), null);
  await page.locator('#answer-0').fill('此内容保留在同一问题轮次。');
  await evidence(page).getByRole('button', { name: '预览' }).click();
  await evidence(page).locator('pre').waitFor();
  await evidence(page).getByRole('button', { name: '关闭预览' }).click();
  delayedArtifact = Promise.withResolvers();
  const pending = page.waitForRequest(request => request.url().endsWith('/api/control') &&
    request.postDataJSON().action === 'artifact');
  await evidence(page).getByRole('button', { name: '预览' }).click();
  await pending;
  await evidence(page).getByText('正在读取产物').waitFor();
  await refocus(page, 'get', () => { detailDenied = fixtures['auth-required']; });
  await token.waitFor();
  delayedArtifact.resolve();
  assert.equal(await page.locator('pre').count(), 0);
  assert.equal(await heading(page, run.title).count(), 0);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('appfoundry.operator-token')), null);
  detailDenied = undefined;
  await token.fill(probe);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.locator('#answer-0').waitFor();
  assert.equal(await page.locator('#answer-0').inputValue(), '此内容保留在同一问题轮次。');
  assert.equal(await evidence(page).locator('pre').count(), 0);
  assert.ok(!page.url().includes(probe));
  artifactDenied = true;
  await evidence(page).getByRole('button', { name: '预览' }).click();
  await evidence(page).getByText('没有访问权限。').waitFor();
  assert.equal(await evidence(page).locator('pre').count(), 0);
  await refocus(page, 'get', () => { detailDenied = fixtures['origin-forbidden']; });
  await heading(page, '没有访问权限').waitFor();
  assert.equal(await page.locator('#answer-0').count(), 0);
});

async function tabTo(page, target, label, key = 'Tab') {
  for (let move = 0; move < 80; move++) {
    if (await focused(target)) return;
    await page.keyboard.press(key);
  }
  assert.fail(`键盘无法到达${label}`);
}

async function visibleKeyboardFocus(target) {
  assert.equal(await focused(target), true);
  assert.equal(await target.evaluate(element => {
    const ring = getComputedStyle(element.closest('.option-tile') ?? element);
    return element.matches(':focus-visible') && ring.outlineStyle !== 'none' && parseFloat(ring.outlineWidth) >= 2;
  }), true, '键盘操作的当前控件有可见焦点轮廓');
}

async function checkTouchTargets(page) {
  const failures = await page.locator('a[href], button, input:not([type="hidden"]), textarea, select, summary, [role="tab"]').evaluateAll(elements => {
    return elements.flatMap(element => {
      if (element.matches(':disabled,.skip-link') || !element.checkVisibility()) return [];
      let target = element;
      if (element.matches('input[type="radio"],input[type="checkbox"]')) target = element.closest('label') ?? element;
      if (element.matches('a[data-run]')) {
        const hitArea = getComputedStyle(element, '::after');
        if (hitArea.content === '""' && hitArea.position === 'absolute' &&
            [hitArea.top, hitArea.right, hitArea.bottom, hitArea.left].every(edge => edge === '0px')) {
          target = element.closest('li') ?? element;
        }
      }
      const { width, height } = target.getBoundingClientRect();
      if (width >= 44 && height >= 44) return [];
      return [{ label: element.getAttribute('aria-label') ?? element.id ?? element.textContent, width, height }];
    });
  });
  assert.deepEqual(failures, [], '窄屏触控目标至少 44×44 CSS px，检查扩展到整行或包裹标签的实际命中区域');
}

for (const width of [1440, 390]) {
  test(`responsive-keyboard-workspace · ${width}px`, async t => {
    const narrow = width === 390;
    const run = data('get-reverifying');
    const snapshot = workbench();
    run.title = 'KeyboardReview' + 'LongUnbrokenProjectTitle'.repeat(3);
    run.workspace = '/srv/' + 'longdirectory'.repeat(75);
    const log = 'longverificationoutput'.repeat(100);
    run.events.push({ id: 'long-log', stage: 'verify', at: run.updatedAt, type: 'log', message: log });
    snapshot.runs.find(row => row.id === run.id).title = run.title;
    const started = Promise.withResolvers();
    const respond = Promise.withResolvers();
    t.after(() => respond.resolve());
    const { page, calls } = await browserPage(t, async input => {
      if (input.action === 'list') return success(snapshot);
      if (input.action === 'get') return success(run);
      assert.equal(input.action, 'start');
      started.resolve();
      await respond.promise;
      return failure(400, '此运行需要检查仓库设置。');
    }, {
      viewport: { width, height: narrow ? 844 : 980 }, hasTouch: narrow, reducedMotion: 'reduce',
    });
    const link = page.getByRole('link', { name: run.title, exact: true });
    const status = page.getByLabel('运行状态', { exact: true });
    const search = page.getByRole('searchbox', { name: '搜索项目名称' });
    const goBack = page.getByRole('link', { name: '返回工作台' });
    const newRun = page.getByRole('link', { name: '新建运行' });
    const enter = () => page.keyboard.press('Enter');
    const checkLayout = async () => {
      await noOverflow(page);
      if (narrow) await checkTouchTargets(page);
    };

    await goto(page);
    await link.waitFor();
    await page.getByRole('status').filter({ hasText: '执行器在线' }).waitFor();
    await checkLayout();
    await screenshot(page, `workbench-${width}.png`);

    await tabTo(page, search, '项目搜索');
    await visibleKeyboardFocus(search);
    await page.keyboard.type('No matching result');
    await page.getByRole('status').filter({ hasText: '没有符合条件的运行' }).waitFor();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('KeyboardReview');
    await tabTo(page, status, '运行状态');
    await visibleKeyboardFocus(status);
    // 输入中文键值以触发 Chromium 原生 select 的键盘查找。
    const keyboard = await page.context().newCDPSession(page);
    try {
      await keyboard.send('Input.dispatchKeyEvent', { type: 'char', key: '运', text: '运', unmodifiedText: '运' });
    } finally {
      await keyboard.detach();
    }
    assert.equal(await status.inputValue(), 'running');
    await link.waitFor();
    assert.equal(await page.locator('[data-run]').count(), 1);
    await checkLayout();
    await tabTo(page, link, '搜索结果');
    await visibleKeyboardFocus(link);
    await enter();
    await heading(page, run.title).waitFor();
    await page.getByText('上次验收', { exact: true }).waitFor();
    await checkLayout();
    await screenshot(page, `run-detail-${width}.png`);

    const runInfo = page.locator('.run-info summary');
    await tabTo(page, runInfo, '运行信息');
    await visibleKeyboardFocus(runInfo);
    await enter();
    await page.getByText(run.workspace, { exact: true }).waitFor();
    await checkLayout();
    if (narrow) {
      const show = page.getByRole('button', { name: '查看阶段' });
      await tabTo(page, show, '查看阶段');
      await visibleKeyboardFocus(show);
      await enter();
      assert.equal(await show.count(), 0);
      await checkLayout();
    }
    const backend = stage(page, 'backend');
    await tabTo(page, backend, '后端实现');
    await visibleKeyboardFocus(backend);
    await enter();
    const backendHeading = evidence(page).getByRole('heading', { name: '后端实现' });
    await backendHeading.waitFor();
    if (narrow) {
      const returnStages = page.getByRole('button', { name: '返回阶段列表' });
      assert.equal(await focused(backendHeading), true);
      await tabTo(page, returnStages, '返回阶段列表', 'Shift+Tab');
      await visibleKeyboardFocus(returnStages);
      await enter();
      assert.equal(await focused(backend), true);
    }
    const verify = stage(page, 'verify');
    await tabTo(page, verify, '验收');
    await visibleKeyboardFocus(verify);
    await enter();
    const artifacts = page.getByRole('tab', { name: '产物' });
    const logs = page.getByRole('tab', { name: '阶段日志' });
    await tabTo(page, artifacts, '产物标签');
    await visibleKeyboardFocus(artifacts);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'tab' &&
      document.activeElement.textContent === '阶段日志');
    await visibleKeyboardFocus(logs);
    assert.equal(await logs.getAttribute('aria-selected'), 'false');
    await page.keyboard.press('Space');
    assert.equal(await logs.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Tab');
    const panel = page.getByRole('tabpanel');
    await visibleKeyboardFocus(panel);
    await panel.getByText(log, { exact: true }).waitFor();
    await checkLayout();
    if (narrow) {
      const returnStages = page.getByRole('button', { name: '返回阶段列表' });
      await returnStages.tap();
      assert.equal(await focused(verify), true);
      await backend.tap();
      assert.equal(await focused(backendHeading), true);
      await returnStages.tap();
      await verify.tap();
      await checkLayout();
    }

    const cancel = page.getByRole('button', { name: '取消运行', exact: true });
    await tabTo(page, cancel, '取消运行');
    await visibleKeyboardFocus(cancel);
    await enter();
    const modal = page.getByRole('dialog', { name: '取消这次运行？' });
    await modal.waitFor();
    const safe = modal.getByRole('button', { name: '继续运行' });
    const confirm = modal.getByRole('button', { name: '取消运行', exact: true });
    await visibleKeyboardFocus(safe);
    await checkLayout();
    await page.keyboard.press('Tab');
    await visibleKeyboardFocus(confirm);
    await page.keyboard.press('Tab');
    await visibleKeyboardFocus(safe);
    await page.keyboard.press('Shift+Tab');
    await visibleKeyboardFocus(confirm);
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    await visibleKeyboardFocus(cancel);
    assert.equal(calls.some(call => call.action === 'cancel'), false);

    await tabTo(page, goBack, '返回工作台', 'Shift+Tab');
    await enter();
    await link.waitFor();
    await visibleKeyboardFocus(link);
    assert.equal(await search.inputValue(), 'KeyboardReview');
    assert.equal(await status.inputValue(), 'running');

    await tabTo(page, newRun, '新建运行', 'Shift+Tab');
    await enter();
    await heading(page, '新建运行').waitFor();
    const mode = page.getByRole('radio', { name: '新建项目' });
    const modeIncremental = page.getByRole('radio', { name: '增量迭代' });
    await tabTo(page, mode, '运行方式');
    await visibleKeyboardFocus(mode);
    await page.keyboard.press('ArrowRight');
    await visibleKeyboardFocus(modeIncremental);
    assert.equal(await modeIncremental.isChecked(), true);
    const title = page.getByLabel('项目名称', { exact: true });
    const repoPath = page.getByLabel('现有仓库路径');
    const idea = page.getByLabel('本次变更');
    await tabTo(page, title, '项目名称');
    await visibleKeyboardFocus(title);
    await page.keyboard.type(run.title);
    await tabTo(page, repoPath, '现有仓库路径');
    await page.keyboard.insertText(run.workspace);
    const mobile = page.getByRole('checkbox', { name: '移动端' });
    await tabTo(page, mobile, '移动端');
    await visibleKeyboardFocus(mobile);
    await page.keyboard.press('Space');
    assert.equal(await mobile.isChecked(), false);
    await tabTo(page, idea, '本次变更');
    await page.keyboard.insertText('检查完整的键盘交互并保留表单输入。');
    const advanced = page.locator('.advanced summary');
    await tabTo(page, advanced, '高级设置');
    await visibleKeyboardFocus(advanced);
    await page.keyboard.press('Space');
    const repair = page.getByLabel('最多自动修复轮数');
    await repair.waitFor();
    await tabTo(page, repair, '修复轮数');
    await page.keyboard.type('2');
    await checkLayout();
    await screenshot(page, `new-run-${width}.png`);

    const submit = startButton(page);
    await tabTo(page, submit, '启动流水线');
    await visibleKeyboardFocus(submit);
    await enter();
    await started.promise;
    await page.locator('form[aria-busy="true"]').getByRole('button', { name: '正在启动' }).waitFor();
    const request = calls.find(call => call.action === 'start');
    assert.equal(request.title, run.title);
    assert.equal(request.repoPath, run.workspace);
    assert.deepEqual(request.platforms, ['web']);
    assert.equal(request.maxRepairs, 2);
    respond.resolve();
    await page.getByRole('alert').filter({ hasText: '此运行需要检查仓库设置。' }).waitFor();
    assert.equal(await page.locator('form').getAttribute('aria-busy'), 'false');
    assert.equal(await repoPath.inputValue(), run.workspace);
    await checkLayout();
  });
}

test('轮询只读取当前视图，详情限频且每通道只有一个在途请求', async t => {
  const run = data('get-reverifying');
  let pending;
  const arrival = Promise.withResolvers();
  const { page, calls } = await browserPage(t, async input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (pending) {
      arrival.resolve();
      await pending.promise;
    }
    return success(run);
  });
  const count = action => calls.filter(call => call.action === action).length;
  await page.clock.install();
  await goto(page);
  const link = page.getByRole('link', { name: run.title });
  await link.waitFor();
  assert.deepEqual(calls.map(call => call.action), ['list']);
  await link.click();
  await heading(page, run.title).waitFor();
  assert.equal(count('list'), 1);
  pending = Promise.withResolvers();
  await page.clock.runFor(2500);
  await arrival.promise;
  assert.equal(count('get'), 2);
  await page.clock.runFor(10_000);
  assert.equal(count('get'), 2);
  assert.equal(count('list'), 1);
  const response = page.waitForResponse(item => item.url().endsWith('/api/control') && item.request().postDataJSON().action === 'get');
  pending.resolve();
  pending = undefined;
  await response;
  await page.clock.runFor(1800);
  assert.equal(count('list'), 1, '详情前台的列表轮询间隔至少为 15 秒');
  const nextHeartbeat = page.waitForResponse(item => item.url().endsWith('/api/control') && item.request().postDataJSON().action === 'list');
  await page.clock.runFor(6500);
  await nextHeartbeat;
  assert.equal(count('list'), 2);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const hiddenGets = count('get');
  await page.clock.runFor(6000);
  assert.equal(count('get'), hiddenGets, '隐藏标签页内不应继续每 2 秒读取详情');
  await page.evaluate(() => { Reflect.deleteProperty(document, 'hidden'); });
  await refocus(page, 'get');
  assert.equal(count('get'), hiddenGets + 1);
  await page.getByRole('link', { name: '返回工作台' }).click();
  await heading(page, '运行工作台').waitFor();
  const previous = count('get');
  const nextList = page.waitForResponse(item => item.url().endsWith('/api/control') && item.request().postDataJSON().action === 'list');
  await page.clock.runFor(6000);
  await nextList;
  assert.equal(count('get'), previous);
  assert.ok(count('list') > 1);
  assert.equal(count('artifact'), 0);
});

test('regression-auth-without-session-storage', async t => {
  const token = 'volatile-operator-token';
  const { page, context } = await browserPage(t, (_, headers) =>
    headers.authorization === 'Bearer ' + token ? fixtures['list-mixed-online'] : fixtures['auth-required']);
  page.setDefaultTimeout(5_000);
  await context.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === sessionStorage && key === 'appfoundry.operator-token') {
        throw new DOMException('Session storage is blocked', 'SecurityError');
      }
      setItem.call(this, key, value);
    };
  });
  await goto(page);
  await page.getByLabel('访问令牌').fill(token);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await heading(page, '运行工作台').waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('appfoundry.operator-token')), null);
  assert.ok(!page.url().includes(token));
});

test('regression-compact-stage-poll-preserves-focus', async t => {
  let run = data('get-parallel');
  const { page } = await browserPage(t, input =>
    input.action === 'list' ? fixtures['list-mixed-online'] : success(run),
  { viewport: { width: 390, height: 844 }, hasTouch: true });
  page.setDefaultTimeout(5_000);
  await goto(page, runHref(run));
  await evidence(page).getByRole('button', { name: '返回阶段列表' }).click();
  await stage(page, 'backend').waitFor();
  const copy = page.getByRole('button', { name: '复制运行链接' });
  await copy.focus();
  await refocus(page, 'get', () => { run = data('get-reverifying'); });
  await page.locator('[data-stage="verify"][aria-pressed="true"]').waitFor();
  assert.equal(await focused(copy), true);
});

test('regression-pending-write-across-routes', async t => {
  const waiting = data('get-waiting');
  let running = data('get-parallel');
  const releaseAnswer = Promise.withResolvers();
  const { page, calls } = await browserPage(t, async input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.action === 'get') return success(input.runId === waiting.id ? waiting : running);
    if (input.action === 'answer') {
      await releaseAnswer.promise;
      return fixtures['answer-current-round'];
    }
    assert.equal(input.action, 'cancel');
    assert.equal(input.runId, running.id);
    running = data('cancel-with-evidence');
    return success(running);
  });
  page.setDefaultTimeout(5_000);
  try {
    await goto(page, runHref(waiting));
    for (const item of waiting.questions) await page.getByLabel(item.text, { exact: true }).fill('待提交的回答');
    const answer = page.waitForRequest(request => request.url().endsWith('/api/control') &&
      request.postDataJSON()?.action === 'answer');
    await page.getByRole('button', { name: '提交回答并继续' }).click();
    await answer;
    await page.getByRole('link', { name: '返回工作台' }).click();
    await page.getByRole('link', { name: running.title }).click();
    await heading(page, running.title).waitFor();
    const cancel = page.getByRole('button', { name: '取消运行', exact: true });
    assert.equal(await cancel.isDisabled(), true);
    const pending = page.getByText('正在等待另一项操作完成', { exact: true });
    await pending.waitFor();
    assert.ok(!calls.some(call => call.action === 'cancel'));
    releaseAnswer.resolve();
    await pending.waitFor({ state: 'hidden' });
    await cancel.click();
    await page.getByRole('dialog').getByRole('button', { name: '取消运行', exact: true }).click();
    await page.getByText('运行已取消', { exact: true }).waitFor();
    assert.equal(calls.filter(call => call.action === 'cancel').length, 1);
  } finally {
    releaseAnswer.resolve();
  }
});
