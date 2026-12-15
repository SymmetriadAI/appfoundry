import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { auditReadability, measureReadability } from '../../lib/prototype-readability.mjs';
import { gallery } from '../../protocol/gallery.example.mjs';
import { photoHandoff } from '../../protocol/photo-handoff.example.mjs';
import { dispatchControl } from '../../lib/control.mjs';
import { createController } from '../../lib/engine.mjs';
import { createStore } from '../../lib/store.mjs';
import { savedEventsSpec } from '../../examples/industry/saved-events.mjs';
import { recordProject } from '../../test-support/record-project.mjs';
import { bindOptionDetails, optionProject } from '../../test-support/option-project.mjs';
import { fixture as discoveryFixture } from '../../test-support/discovery-fixture.mjs';
import { observeFeature } from '../../lib/feature-probe.mjs';
import { traceRequirements } from '../../lib/requirements.mjs';
import { validateBriefData } from '../../lib/stage-validation.mjs';
import { browserPage, data, failure, fixtures, noOverflow, refocus, repo, runHref, screenshot, serveBuild, success, workbench } from './browser-harness.mjs';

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
      fixture.request.reviewGates = ['prototype'];
      fixture.body.data.reviewGates = ['prototype'];
      fixture.request.models.frontend.model = 'gpt-6.2-sol-ci';
      fixture.body.data.models.frontend.model = fixture.request.models.frontend.model;
    } else {
      fixture.request.reviewGates = ['direction', 'prototype'];
      fixture.body.data.reviewGates = ['direction', 'prototype'];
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
  const project = page.getByLabel('项目名称', { exact: true });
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
  await page.getByText('高级设置', { exact: true }).click();
  const direction = page.getByRole('checkbox', { name: '有静态候选图时，等我选择视觉方向' });
  assert.equal(await direction.isChecked(), false);
  await direction.check();
  await page.getByRole('checkbox', { name: '原型完成后等待确认' }).check();
  await page.getByRole('checkbox', { name: 'Web', exact: true }).uncheck();
  assert.equal(await direction.count(), 0);
  await page.getByRole('checkbox', { name: 'Web', exact: true }).check();
  assert.ok(await direction.isChecked());
  await submitOnce('new');

  await goto(page, '/?view=new');
  await page.getByRole('radio', { name: '增量迭代' }).check();
  const params = starts.get('incremental').fixture.request;
  await project.fill(params.title);
  await page.getByLabel('现有仓库路径').fill(params.repoPath);
  await page.getByLabel('本次变更').fill(params.idea);
  await page.getByRole('checkbox', { name: '移动端' }).uncheck();
  await page.getByText('高级设置', { exact: true }).click();
  assert.equal(await direction.count(), 0);
  await page.getByRole('checkbox', { name: '原型完成后等待确认' }).check();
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
  const project = page.getByLabel('项目名称', { exact: true });
  const repository = page.getByLabel('现有仓库路径');
  const idea = page.getByLabel('本次变更');
  const web = page.getByRole('checkbox', { name: 'Web' });
  const mobile = page.getByRole('checkbox', { name: '移动端' });
  const incremental = page.getByRole('radio', { name: '增量迭代' });
  const buildModel = page.getByLabel('前端实现的模型');
  const buildEffort = page.getByLabel('前端实现的推理强度');
  const repairs = page.getByLabel('最多自动修复轮数');
  const draft = {
    action: 'start', title: '表单校验', mode: 'incremental', platforms: ['web'], market: 'tob',
    repoPath: '/srv/fixtures/repo', idea: '保留草稿并显示校验错误。',
    maxRepairs: 3, models: { frontend: { model: 'fixture-model', effort: 'high' } },
  };
  async function assertDraft() {
    assert.equal(new URL(page.url()).search, '?view=new');
    assert.equal(await project.inputValue(), draft.title);
    assert.equal(await repository.inputValue(), draft.repoPath);
    assert.equal(await page.locator('#new-market').inputValue(), draft.market);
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
  await page.locator('#new-market').selectOption(draft.market);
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
  const project = page.getByLabel('项目名称', { exact: true });
  const ideaInput = page.getByLabel('产品构想', { exact: true });
  const newRun = page.getByRole('link', { name: '新建运行' });
  const unknown = page.getByText('启动结果未知', { exact: false });
  await goto(page, '/?view=new');
  const audience = page.locator('#new-market');
  assert.deepEqual(await audience.locator('option').evaluateAll(items => items.map(item => item.value)), ['auto', 'tob', 'toc', 'mixed']);
  await audience.selectOption('mixed');
  await project.fill(first);
  await ideaInput.fill(idea);
  await startButton(page).click();
  await unknown.waitFor();
  await page.reload();
  await page.getByRole('button', { name: '恢复上次提交' }).waitFor();
  assert.equal(await audience.inputValue(), 'mixed');
  assert.equal(await project.inputValue(), first);
  assert.equal(await ideaInput.inputValue(), idea);
  await page.getByRole('link', { name: '返回工作台' }).click();
  await page.getByRole('link', { name: first }).waitFor();
  await newRun.click();
  assert.equal(await project.inputValue(), first);
  assert.equal(await ideaInput.inputValue(), idea);
  await audience.selectOption('toc');
  await project.fill(second);
  await startButton(page).click();
  await unknown.waitFor();

  await page.reload();
  await page.getByRole('button', { name: '恢复上次提交' }).waitFor();
  assert.equal(await audience.inputValue(), 'toc');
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
  await page.getByText('ToB + ToC', { exact: true }).waitFor();
  assert.equal((await controller.get({ runId: submissions[1].runId })).market, 'toc');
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
  const scope = { mode: 'new', platforms: ['web'] };
  const brief = validateBriefData(JSON.parse(await readFile(join(repo, 'protocol/brief-v2.example.json'))), scope);
  const caseId = 'retry-and-confirm-cancel';
  const { rows } = traceRequirements(brief, scope, { cases: [{ id: caseId, kind: 'functional',
    featureIds: ['cancel-run'], platform: 'web', flowIds: ['start-and-unblock-run'] }] });
  const observations = [];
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
  observations.push(await observeFeature(rows, caseId, modal));
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  assert.equal(await focused(trigger), true);
  assert.equal(calls.filter(call => call.action === 'cancel').length, 0);
  await trigger.click();
  await modal.getByRole('button', { name: '取消运行' }).click();
  await page.getByText('运行已取消', { exact: true }).waitFor();
  await page.locator('.run-heading').getByText('已取消', { exact: true }).waitFor();
  observations.push(await observeFeature(rows, caseId, page.locator('.run-heading .title-line')));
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
  observations.push(await observeFeature(rows, caseId, page.locator('.run-heading .title-line')));
  assert.deepEqual(observations.map(item => item.state), rows[0].page.states);
  assert.equal(JSON.stringify(observations).includes(concurrent.id), false);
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
    await page.locator('dialog').dispatchEvent('close');
    await visibleKeyboardFocus(goBack);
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

test('languages follow browser preferences and preserve drafts, routes and saved choices', async t => {
  const { page } = await browserPage(t, () => success(workbench()), { locale: 'en-GB', viewport: { width: 390, height: 844 } });
  await goto(page);
  await heading(page, 'Workbench').waitFor();
  await page.getByRole('link', { name: 'New run' }).click();
  await page.getByLabel('Project name', { exact: true }).fill('My 项目');
  const before = page.url();
  const picker = page.getByRole('group', { name: 'Language' }).getByRole('button', { name: '中文' });
  await picker.focus();
  await picker.press('Enter');
  await heading(page, '新建运行').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
  assert.equal(await page.getByLabel('项目名称', { exact: true }).inputValue(), 'My 项目');
  assert.equal(page.url(), before);
  await page.reload();
  await heading(page, '新建运行').waitFor();
  await page.getByRole('group', { name: '语言' }).getByRole('button', { name: 'English' }).click();
  await heading(page, 'New run').waitFor();
  assert.equal(await page.title(), 'New run · AppFoundry');
  await noOverflow(page);
  await page.getByRole('link', { name: 'Design library' }).click();
  await heading(page, 'Design library').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  const fallback = await browserPage(t, () => success(workbench()), { locale: 'fr-FR' });
  await goto(fallback.page);
  await heading(fallback.page, '运行工作台').waitFor();
  assert.equal(await fallback.page.locator('html').getAttribute('lang'), 'zh-CN');
});

test('task-comparison-repair-and-live-replay', async t => {
  const run = data('get-waiting');
  run.currentStage = 'prototype';
  run.questions = [];
  run.stages.prototype = { status: 'waiting', attempt: 1 };
  run.prototypeReview = { attempt: 1, revisionUsed: false };
  const id = 'approve', pageIds = ['queue', 'photo'];
  const sheets = ['first', 'second', 'final'].flatMap(view => [1440, 390].map((width, index) => ({
    id, width, view, path: '.appfoundry/web-auditions/group-0-' + view + '-' + index + '.webp',
  })));
  run.webTasks = {
    tasks: [{ id, actor: 'editor', roles: ['explore', 'operate'], pageIds, goal: '确认返修照片并批准交付',
      market: 'tob', exploration: 'interaction' }],
    groups: [{ id, taskIds: [id], pageIds }], trialIds: [id], prototypeAttempt: 1,
    comparisons: [{ id, winner: 'second', comparison: '并排对比方便核对返修细节。', sheets,
      totals: { first: { score: 4, eligible: true }, second: { score: 4.2, eligible: true } }, signature: '并排校样' }],
  };
  const image = { stage: 'prototype', stageAttempt: 1, kind: 'image' };
  run.artifacts = [{ ...image, id: 'queue', path: '.appfoundry/prototype/queue-desktop.png' },
    ...sheets.map((sheet, i) => ({ ...image, id: 'sheet-' + i, path: sheet.path }))];
  const { page, calls } = await browserPage(t, input => {
    if (input.action === 'list') return success(workbench());
    if (input.action === 'get') return success(run);
    if (input.action === 'artifact') return success(data('artifact-png'));
  }, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await goto(page, runHref(run));
  const panel = page.locator('.web-tasks');
  const expand = () => panel.locator(':scope > summary').click();
  await expand();
  assert.equal(await page.locator('.prototype-versions .artifact').count(), 1);
  await panel.getByText(/入选方案 B/).waitFor();
  await panel.getByText('企业用户 · 交互选型').waitFor();
  await panel.getByText('方案 A 4/5 · 方案 B 4.2/5').waitFor();
  await panel.getByText('保留的设计特征 · 并排校样').waitFor();
  await panel.getByText('待正式回放').waitFor();
  await panel.getByText('对比任务截图（6 张）').click();
  assert.equal(calls.some(call => call.action === 'artifact'), false);
  await panel.locator('[data-artifact="sheet-3"]').click();
  await panel.getByRole('img', { name: '方案 B · approve · 390 px' }).waitFor();
  assert.deepEqual(calls.filter(call => call.action === 'artifact').map(call => call.artifactId), ['sheet-3']);
  await noOverflow(page);
  const state = data('get-reverifying');
  Object.assign(run, { status: state.status, currentStage: state.currentStage, stages: state.stages,
    prototypeReview: undefined, repairCount: 1 });
  run.webTasks.repair = { affected: { taskIds: [id], global: false, resources: ['photo'] },
    attempts: [{ complete: true, taskIds: [id], infrastructure: false,
      scenarios: { passed: ['handoff-wide', 'handoff-narrow'], missing: [], failed: [] } }] };
  const passed = width => ({ id, width, passed: true, steps: 3, records: true, reordered: true });
  const evidence = { id: 'web-task-trials', kind: 'web-task', passed: false,
    tasks: [passed(1440), { id, width: 390, passed: false, step: 2 }] };
  run.verification = { passed: false, stageAttempt: 1, evidence: [evidence] };
  await page.reload();
  await expand();
  await panel.getByText(/局部复查通过 · 交付以完整验收为准/).waitFor();
  await panel.getByText('浏览器场景通过 2/2 项').waitFor();
  await panel.getByText('上次验收 · 390 px 未通过 · 第 2 步').waitFor();
  assert.equal(await panel.locator('[data-tone=success]').count(), 0);
  await noOverflow(page);
  await screenshot(page, 'task-repair-390.png');
  await page.getByRole('group', { name: '语言' }).getByRole('button', { name: 'English' }).click();
  await panel.getByText('Previous verification · Failed at 390 px · Step 2').waitFor();
  await panel.getByText('Browser scenarios passed · 2/2').waitFor();
  await noOverflow(page);
  evidence.tasks[1] = { id, width: 390, passed: false, phase: 'records', reordered: true };
  await refocus(page, 'get');
  await panel.getByText('Previous verification · Failed at 390 px · After reordering · Stored record check failed').waitFor();
  await noOverflow(page);
  run.verification = { passed: false, stageAttempt: 2, evidence: [{ ...evidence, tasks: [passed(1440)] }] };
  await refocus(page, 'get');
  await panel.getByText('Live replay · Incomplete evidence').waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  run.verification = { passed: true, stageAttempt: 2, evidence: [{ ...evidence, passed: true, tasks: [passed(1440), passed(390)] }],
    webRevision: { pages: [{ owner: id, id: 'queue', file: 'src/approved/queue.jsx', changed: true }] },
    review: { revisionReview: [{ id: 'queue', desktop: 'Rows in columns', narrow: 'Details stack',
      behavior: 'Only the selected photo changed', blocker: false }] } };
  await refocus(page, 'get');
  await panel.getByText('Live replay · Both widths passed · Both record orders checked').waitFor();
  await panel.getByText('Implementation changed · queue · No blocking issues').click();
  await panel.getByText('Observed behavior · Only the selected photo changed').waitFor();
  await noOverflow(page);
  await screenshot(page, 'task-replay-1440.png');
  Object.assign(run.webTasks.tasks[0], { market: 'toc', exploration: 'visual' });
  run.webTasks.comparisons = [{ id, mode: 'replay', sheets: sheets.filter(sheet => sheet.view === 'final') }];
  await refocus(page, 'get');
  await panel.getByText('Consumer · Visual comparison').waitFor();
  await panel.getByText(/Replay of the selected visual design/).waitFor();
  await panel.getByText('View replay screenshots (2)').waitFor();
  assert.equal(await panel.getByText(/Selected Option B/).count(), 0);
  await noOverflow(page);
});

test('direction review compares current scenes, handles unreadable images and submits the explicit choice', async t => {
  const draft = data('get-waiting');
  draft.currentStage = 'design';
  draft.questions = [];
  draft.stages.design = { status: 'waiting', attempt: 2 };
  draft.directionReview = { attempt: 2, recommended: 'B', comparison: 'A keeps the evidence in view.',
    candidates: ['A', 'B', 'C'].map((id, index) => ({
      id, signature: id + ' proof sheet', eligible: id !== 'C', blocker: id === 'C' ? 'Wrong object' : '',
      nextSteps: 'Keep the date legible.', score: [4, 5, 3][index],
      images: [0, 1, 2, 3].map(position => id + '-' + position + '.png'),
    })) };
  draft.artifacts = draft.directionReview.candidates.flatMap(candidate => candidate.images.map(path =>
    ({ id: path, path, kind: 'image', stage: 'design', stageAttempt: 2 })));
  draft.artifacts.push({ ...draft.artifacts[0], id: 'earlier-image', stageAttempt: 1 });
  let latest = draft, deny = true;
  const { page, calls } = await browserPage(t, input => {
    if (input.action === 'list') return success(workbench());
    if (input.action === 'get') return success(latest);
    if (input.action === 'artifact') {
      assert.notEqual(input.artifactId, 'earlier-image');
      if (deny && input.artifactId === 'A-0.png') return failure(403, '没有访问权限。');
      return success({ mime: 'image/png', filename: input.artifactId, encoding: 'base64',
        content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nksAAAAASUVORK5CYII=' });
    }
    if (input.action === 'review_direction') {
      latest = { ...draft, status: 'queued', directionReview: { ...draft.directionReview, choice: input.choice } };
      return success(latest);
    }
  }, { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await goto(page, runHref(draft));
  const review = page.getByRole('region', { name: '选择视觉方向' });
  await review.getByText('没有访问权限。').waitFor();
  const choose = review.getByRole('radio', { name: /方向 A/ });
  assert.ok(await choose.isDisabled());
  assert.ok(await review.getByRole('button', { name: '确认方向并继续' }).isDisabled());
  assert.ok(await review.getByRole('radio', { name: /方向 C/ }).isDisabled());
  deny = false;
  await review.getByRole('button', { name: '重新读取产物' }).click();
  await choose.check();
  const enlarge = review.getByRole('button', { name: /放大查看 方向 A/ });
  await enlarge.press('Enter');
  await page.getByRole('dialog', { name: /方向 A/ }).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await focused(enlarge));
  await review.getByRole('button', { name: '窄屏布局' }).click();
  await review.getByRole('combobox').selectOption('1');
  await review.getByRole('img', { name: '方向 A · 窄屏布局 · 场景 2' }).waitFor();
  assert.ok(calls.some(input => input.artifactId === 'A-3.png'));
  assert.ok(await choose.isChecked());
  await noOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'English', exact: true }).click();
  const english = page.getByRole('region', { name: 'Choose a visual direction' });
  await english.getByText('Compare reviews').click();
  await noOverflow(page);
  await english.getByRole('button', { name: 'Use direction A and continue' }).click();
  await english.waitFor({ state: 'hidden' });
  assert.deepEqual(calls.filter(input => input.action === 'review_direction'), [
    { action: 'review_direction', runId: draft.id, expectedAttempt: 2, choice: 'A' },
  ]);
});

test('review-prototype-and-resume', async t => {
  const draft = data('get-waiting');
  draft.currentStage = 'prototype';
  draft.questions = [];
  draft.stages.prototype = { status: 'waiting', attempt: 1 };
  draft.prototypeReview = { attempt: 1, revisionUsed: false, revisionCount: 0, revisionLimit: 3 };
  draft.artifacts = [{ id: 'review-desktop', stage: 'prototype', stageAttempt: 1, kind: 'image',
    path: '.appfoundry/prototype/workbench-desktop.png', label: '工作台 · 桌面' }];
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nksAAAAASUVORK5CYII=';
  let latest = draft;
  const { page, calls } = await browserPage(t, input => {
    if (input.action === 'list') return success(workbench());
    if (input.action === 'get') return success(latest);
    if (input.action === 'artifact') return success({ mime: 'image/png', filename: 'workbench-desktop.png', encoding: 'base64', content: image });
    if (input.action === 'review_prototype') {
      latest = input.decision === 'revise' ? {
        ...latest, prototypeReview: { attempt: 2, revisionUsed: true, revisionCount: 1, revisionLimit: 3 },
        stages: { ...latest.stages, prototype: { status: 'waiting', attempt: 2 } },
        artifacts: [...latest.artifacts, { ...latest.artifacts[0], id: 'review-revised', stageAttempt: 2, label: '工作台 · 新版' }],
      } : { ...latest, status: 'queued', currentStage: 'contracts' };
      return success(latest);
    }
  }, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await goto(page, runHref(draft));
  const review = page.getByRole('region', { name: '确认原型' });
  await review.getByRole('textbox', { name: '视觉反馈（剩余 3 轮）' }).waitFor();
  await review.getByRole('button', { name: '预览', exact: true }).click();
  await review.getByRole('img', { name: '工作台 · 桌面' }).waitFor();
  await review.getByRole('textbox').fill('将唯一主操作放在标题旁。');
  await page.getByRole('link', { name: '返回工作台' }).click();
  await review.waitFor({ state: 'hidden' });
  await page.goBack();
  await review.waitFor();
  assert.equal(await review.getByRole('textbox').inputValue(), '将唯一主操作放在标题旁。');
  await review.getByRole('button', { name: '提交反馈并精修' }).click();
  await review.getByText('工作台 · 新版', { exact: true }).waitFor();
  assert.equal(await review.getByRole('textbox', { name: '视觉反馈（剩余 2 轮）' }).inputValue(), '');
  assert.equal(await review.getByText('工作台 · 桌面', { exact: true }).count(), 1);
  const groups = review.getByRole('button', { name: '展开本组图片' });
  await groups.first().click();
  await groups.first().click();
  await review.getByRole('img', { name: '工作台 · 新版' }).waitFor();
  await review.getByRole('img', { name: '工作台 · 桌面' }).waitFor();
  await review.getByRole('button', { name: '确认并继续' }).click();
  await review.waitFor({ state: 'hidden' });
  assert.deepEqual(calls.filter(input => input.action === 'review_prototype'), [
    { action: 'review_prototype', runId: draft.id, expectedAttempt: 1, decision: 'revise', feedback: '将唯一主操作放在标题旁。' },
    { action: 'review_prototype', runId: draft.id, expectedAttempt: 2, decision: 'approve' },
  ]);
  await noOverflow(page);
});

test('a legacy review with only a logo and an earlier screenshot cannot confirm and can request recovery', async t => {
  const draft = data('get-waiting');
  draft.currentStage = 'prototype';
  draft.questions = [];
  draft.stages.prototype = { status: 'waiting', attempt: 2 };
  draft.prototypeReview = { attempt: 2, revisionUsed: true };
  draft.artifacts = [
    { id: 'old', stage: 'prototype', stageAttempt: 1, kind: 'image', path: '.appfoundry/prototype/workbench-desktop.png' },
    { id: 'logo', stage: 'prototype', stageAttempt: 2, kind: 'image', path: '.appfoundry/prototype/brand/logo.png' },
  ];
  const { page } = await browserPage(t, input => success(input.action === 'get' ? draft : workbench()));
  await goto(page, runHref(draft));
  const review = page.getByRole('region', { name: '确认原型' });
  await review.getByText('当前版本缺少可预览的页面截图。').waitFor();
  assert.ok(await review.getByRole('button', { name: '确认并继续' }).isDisabled());
  await review.getByRole('textbox').fill('请重新生成页面预览。');
  assert.ok(await review.getByRole('button', { name: '提交反馈并精修' }).isEnabled());
});

test('workbench-visual-evidence-and-reduced-motion', async t => {
  const directory = join(repo, 'test-results/appfoundry');
  await mkdir(directory, { recursive: true });
  const snapshot = workbench();
  for (const [viewport, width, height] of [['desktop', 1440, 900], ['narrow', 390, 844]]) {
    for (const [locale, language, title] of [['zh', 'zh-CN', '运行工作台'], ['en', 'en-US', 'Workbench']]) {
      const { page, context } = await browserPage(t, () => success(snapshot), {
        locale: language, viewport: { width, height }, reducedMotion: 'reduce', deviceScaleFactor: 1,
      });
      try {
        await goto(page);
        await heading(page, title).waitFor();
        await runLinks(page).first().waitFor();
        await noOverflow(page);
        const documentLanguage = await page.locator('html').getAttribute('lang');
        assert.ok(documentLanguage.startsWith(locale));
        const transitionName = await page.locator('.canvas').evaluate(element => getComputedStyle(element).viewTransitionName);
        // The navigation surface uses an immediate state change under reduced motion.
        assert.equal(transitionName, 'none');
        await page.screenshot({ path: join(directory, `workbench-${viewport}-${locale}.png`),
          fullPage: false, animations: 'disabled' });
      } finally {
        await context.close();
      }
    }
  }
});

test('Chromium prototype audit measures rendered text, first-view actions and clipping', async t => {
  const { page } = await browserPage(t, () => success(workbench()), { viewport: { width: 390, height: 844 } });
  await page.setContent(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      body { background:#fff; color:#18212b; font:16px/1.55 system-ui; }
      h1 { font-size: 29px; }
      .low-contrast { color:#b9c2cc; font-size:11px; }
      .clipped { overflow:hidden; width:40px; white-space:nowrap; }
      button { background:#154aa9; color:#fff; padding:8px; width:75px; }
    </style>
    <main><h1>Review delivery</h1><p class="low-contrast">Unreadable reference</p>
    <p class="clipped">Status contains a very long filename</p><button data-primary-action>Approve and continue</button></main>`);
  const options = { primaryAction: 'Approve and continue', viewport: 'narrow', locale: 'en' };
  const first = await page.evaluate(auditReadability, options);
  for (const code of ['small-text', 'wrapped-action']) assert.equal(first.findings.find(item => item.code === code)?.severity, 'warning', code);
  for (const code of ['text-contrast', 'clipped-text']) assert.equal(first.findings.find(item => item.code === code)?.severity, 'error', code);
  await page.locator('main').evaluate(main => { main.style.marginTop = '110vh'; });
  const belowFold = await page.evaluate(auditReadability, options);
  for (const code of ['heading-fold', 'primary-action']) assert.equal(belowFold.findings.find(item => item.code === code)?.severity, 'warning', code);
  await page.locator('main').evaluate(main => { main.style.marginTop = ''; });
  const unexpected = await page.evaluate(auditReadability, { ...options, primaryAction: null });
  assert.equal(unexpected.findings.find(item => item.code === 'primary-action')?.severity, 'error');
  await page.addStyleTag({ content: '.low-contrast { color:#18212b; font-size:14px; }.clipped { width:auto; overflow:visible; white-space:normal; } button { width:auto; }' });
  assert.equal((await page.evaluate(auditReadability, options)).errors, 0);
});

test('a clipped skip link is absent at rest and audited again when visible', async t => {
  const { page } = await browserPage(t, () => success(workbench()));
  await page.setContent(`<style>
    a,header {position:absolute;left:8px;top:8px;background:white;color:black}
    a:not(:focus) {clip-path:inset(50%)}
    main {padding-top:80px}
    [data-primary-action] {background:#101010;color:white}
  </style><a href="#main"><span>Skip to content</span></a>
    <header>AppFoundry</header><main id="main"><h1>Start a project</h1><button data-primary-action>Start</button></main>`);
  const audit = async () => (await page.evaluate(auditReadability, { primaryAction: 'Start', viewport: 'desktop' }))
    .findings.map(item => item.code).filter(code => ['overlapping-text', 'competing-actions'].includes(code));
  assert.deepEqual(await audit(), []);
  await page.keyboard.press('Tab');
  assert.deepEqual(await audit(), ['overlapping-text', 'competing-actions']);
  await page.locator('a').evaluate(el => { el.style.clipPath = 'inset(20%)'; });
  assert.ok((await audit()).includes('overlapping-text'));
  await page.locator('a').evaluate(el => { el.style.clip = 'rect(0px,0px,0px,0px)'; });
  assert.deepEqual(await audit(), []);
});

test('landing audit counts visible language switchers across global and section navigation', async t => {
  const { page } = await browserPage(t, () => success(workbench()));
  const options = { surface: 'landing', pageId: 'home', viewport: 'desktop', locale: 'zh' };
  const english = '<a href="./home.en.html#workflow" hreflang="en">English</a>';
  const nav = '<nav data-locale-switcher><a href="home.html">中文</a>' + english + '</nav>';
  const codes = async (header, content, surface = 'landing') => {
    await page.setContent('<html lang="zh"><header>' + header + '</header><main><h1>工作流</h1>' + content + '</main></html>');
    const audit = await page.evaluate(auditReadability, { ...options, surface });
    return audit.findings.map(entry => entry.code).filter(code => code.startsWith('locale-switcher'));
  };
  assert.deepEqual(await codes(nav + '<div hidden>' + nav + '</div>', '<a href="guide.pdf" hreflang="en">English</a>'), []);
  assert.deepEqual(await codes('<nav>' + english + '</nav>', ''), []);
  assert.deepEqual(await codes('', ''), ['locale-switcher-count']);
  assert.deepEqual(await codes('<nav>' + english.repeat(2) + '</nav>', ''), ['locale-switcher-count']);
  const repeated = ('<section><nav>' + english + '</nav></section>').repeat(7);
  assert.deepEqual(await codes(nav, repeated), ['locale-switcher-placement', 'locale-switcher-count']);
  assert.deepEqual(await codes('', repeated, 'product'), []);
});

test('devtool benchmark distinguishes visible hero evidence from setup code and hidden panels', async t => {
  const { page } = await browserPage(t, () => success(workbench()));
  const audit = async (hero, options = {}, href = '#start') => {
    await page.setContent(`<html lang="en"><main><h1>Git delivery</h1><a data-primary-action href="${href}">Start</a>
      ${hero}<section id="start"><code>npm start</code></section></main></html>`);
    const result = await page.evaluate(auditReadability, {
      surface: 'landing', primaryAction: 'Start', viewport: 'desktop', evalQuickstart: ['npm start'], ...options,
    });
    return result.findings.filter(f => ['hero-artifact', 'quickstart-destination'].includes(f.code)).map(f => [f.code, f.severity]);
  };
  assert.deepEqual(await audit('<code hidden>npm start</code>'), [['hero-artifact', 'warning']]);
  assert.deepEqual(await audit('<div style="height:200vh"></div><code>npm start</code>'), [['hero-artifact', 'warning']]);
  assert.deepEqual(await audit('<pre><code>npm start</code></pre>'), []);
  assert.deepEqual(await audit('', { viewport: 'narrow' }), []);
  assert.deepEqual(await audit('', { evalQuickstart: undefined }), []);
  assert.deepEqual(await audit('<samp>npm start</samp>', {}, '/start'), [['quickstart-destination', 'error']]);
});

test('painted scrims and gradients, multi-line choices and scrollable code respect the readability contract', async t => {
  const { page } = await browserPage(t, () => success(workbench()), { viewport: { width: 390, height: 844 } });
  await page.setContent(`<html lang="en"><style>
    body{font:16px/1.5 sans-serif;background:white;color:#151515}
    header{background:white;position:relative;isolation:isolate;color:white}
    header::before{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(#222,#303030)}
    button{font:inherit;padding:6px;background:#161616;color:white}
    .secondary{background:linear-gradient(#263747,#263747)}
    article{overflow:hidden;border-radius:8px;width:120px} pre{overflow-x:auto;font:14px monospace}
    .bad{background:linear-gradient(white,#fafafa);color:#ddd}
    </style><header><h1>Deployment</h1></header><main><button data-primary-action>Ship</button>
    <button class="secondary">Select a plan<br>Monthly billing</button>
    <article><pre>git diff --stat origin/main...HEAD</pre></article>
    <p class="bad">Low contrast note</p></main></html>`);
  const result = await measureReadability(page, { fullPage: true }, { primaryAction: 'Ship', viewport: 'narrow' });
  const errors = result.findings.filter(item => item.severity === 'error');
  assert.deepEqual(errors.map(item => [item.code, item.text]), [['text-contrast', 'Low contrast note']]);
  assert.ok(result.findings.some(item => item.code === 'competing-actions' && item.severity === 'warning'));
});

test('verification displays motion measurements, findings and their scope in both languages', async t => {
  const run = data('get-delivered');
  run.verification.evidence = [{ id: 'browser', kind: 'web-e2e', passed: true, motion: [
    { reducedMotion: false, activeAnimationCount: 4, exercised: true, findings: [
      { element: 'button', severity: 'warning', code: 'long-duration', detail: '600 ms' },
    ] },
    { reducedMotion: true, activeAnimationCount: 0, exercised: false, findings: [] },
  ] }];
  const { page } = await browserPage(t, input => input.action === 'list' ? fixtures['list-mixed-online'] : success(run));
  await goto(page, runHref(run));
  await stage(page, 'verify').click();
  const block = evidence(page).locator('.verify-block');
  await block.getByText('浏览器动效观测').press('Enter');
  assert.match(await block.innerText(), /正常动态 · 采样时同时运行的动画最多 4 个 · 已操作页面/);
  assert.match(await block.innerText(), /button 600 ms/);
  assert.match(await block.innerText(), /减弱动态 · 采样时同时运行的动画最多 0 个 · 仅页面采样/);
  await page.getByRole('group', { name: '语言' }).getByRole('button', { name: 'English' }).click();
  await block.getByText('Browser motion observations').waitFor();
  assert.match(await block.innerText(), /Standard motion · Peak concurrent animations sampled: 4 · Interaction exercised/);
  assert.match(await block.innerText(), /Reduced motion · Peak concurrent animations sampled: 0 · Page only/);
  await noOverflow(page);
});

test('mixed audience preflight shows distinct organization and consumer cases on narrow screens', async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-gallery-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const controller = createController(createStore({ home, url: '', key: '' }));
  const { market, idea, productMarkdown, brief, platforms } = gallery();
  const { digest } = await controller.assess_requirements({ market, idea, productMarkdown, brief, platforms });
  const run = await controller.startFromSpec({ title: '共享相册', market, idea, platforms,
    spec: { productMarkdown, brief, approvedDigest: digest } });
  const { page } = await browserPage(t, async input => success(await dispatchControl(controller, input)));
  await page.setViewportSize({ width: 390, height: 844 });
  await goto(page, '/?view=new');
  await page.locator('#new-market').selectOption('mixed');
  await noOverflow(page);
  await screenshot(page, 'market-narrow.png');
  await goto(page, runHref(run));
  const panel = page.locator('.requirements');
  await panel.getByText('功能与验收').click();
  await panel.getByText('模块复用计划').waitFor();
  for (const label of ['文件存储 ToB', '文件存储 ToC', '社交关系 ToC', '支付与订阅 ToB']) {
    await panel.getByText(label, { exact: false }).waitFor();
  }
  await noOverflow(page);
  assert.match(await panel.locator('[title="af-storage-toc-web"]').innerText(), /上传私密图片 · Web · 待验证/);
  await screenshot(page, 'modules-narrow.png');
  await panel.locator('article').first().screenshot({ path: join(repo, 'test-results/workbench/module-plan.png') });
  await page.getByRole('button', { name: 'English' }).click();
  await panel.getByText('Module reuse plan').waitFor();
  await panel.getByText('Organizations and members ToB').waitFor();
  await noOverflow(page);
});

test('a Web submission uses the full graph without asking for a workflow', async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-relaxed-form-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const controller = createController(createStore({ home, url: '', key: '' }));
  const { page, calls } = await browserPage(t, async input => success(await dispatchControl(controller, input)));
  await goto(page, '/?view=new');
  await page.locator('input[value="mobile"]').uncheck();
  await page.locator('#new-title').fill('工具落地页');
  await page.locator('#new-idea').fill('开源工具的产品介绍页');
  assert.equal(await page.locator('#new-workflow').count(), 0);
  await startButton(page).click();
  await heading(page, '工具落地页').waitFor();
  const submitted = calls.find(input => input.action === 'start');
  assert.deepEqual(submitted.platforms, ['web']);
  assert.ok(!('workflow' in submitted) && !('directBuild' in submitted));
  await page.reload();
  await stage(page, 'prototype').waitFor();
  await stage(page, 'contracts').waitFor();
});

test('a handoff separates another actor’s failed selection from a passing individual journey', async t => {
  const run = data('get-reverifying');
  run.requirements = await createController().assess_requirements(photoHandoff());
  run.verification = { passed: false, stageAttempt: 1, coverage: [{
    layer: 'web-e2e', expected: 5, passed: 4, complete: false, cases: [], features: [],
    journeys: run.requirements.webCoverage.journeys.map(path => ({ id: path.id, status: 'passed' })),
    handoffs: [{ id: 'retouch', width: 1440, status: 'passed' },
      { id: 'retouch', width: 390, status: 'failed', leg: 2, reason: 'identity' }],
  }] };
  const { page } = await browserPage(t, input => input.action === 'list' ? fixtures['list-mixed-online'] : success(run),
    { viewport: { width: 390, height: 844 } });
  await goto(page, runHref(run));
  const panel = page.locator('.requirements');
  await panel.getByText('3 项功能', { exact: true }).click();
  await panel.getByText('浏览器实测通过 3/3 条路径').waitFor();
  await panel.getByText('跨角色交接 · 上次验收').waitFor();
  await panel.getByText('1440 px · 实测通过').waitFor();
  await panel.getByText('390 px · 未通过 · editor · 记录不一致').waitFor();
  await noOverflow(page);
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await panel.getByText('390 px · Not passed · editor · Record identity mismatch').waitFor();
  await noOverflow(page);
});

test('record journeys explain identity, membership and a failed reload in both languages', async t => {
  const run = data('get-waiting');
  const { request } = recordProject();
  run.title = '阅读活动日程';
  run.platforms = ['web'];
  run.status = 'running';
  run.questions = [];
  run.requirements = await createController().assess_requirements(request);
  const { page } = await browserPage(t, async input => input.action === 'list' ? fixtures['list-mixed-online'] : success(run));
  await goto(page, runHref(run));
  const panel = page.locator('.requirements');
  await panel.getByText('2 项功能', { exact: true }).click();
  await panel.getByText('计划核对 6 次列表内容、2 次记录操作和 2 次刷新结果').waitFor();
  await panel.getByText('浏览器实测通过 0/1 条路径').waitFor();
  await panel.getByText('尚未执行', { exact: true }).first().waitFor();
  await refocus(page, 'get', () => {
    run.verification = { coverage: [{ layer: 'web-e2e', expected: 1, passed: 0, complete: false,
      cases: [], features: [], journeys: [{ id: 'saved-events', status: 'failed', step: 24, reason: 'empty-message' }] }] };
  });
  const failed = panel.locator('.decision-path[open]');
  await failed.getByText(/记录已清空，缺少预期的空状态提示/).waitFor();
  const text = await failed.innerText();
  assert.match(text, /11\. “Saved events”应依次且仅列出 late \(Title #8 \+ Day #9\).*early \(Title #3 \+ Day #4\)/);
  assert.match(text, /仅“Day”应不同/);
  assert.match(text, /12\. 打开“Saved events”中的记录 early/);
  assert.match(text, /17\. 从“Saved events”删除记录 early/);
  assert.match(text, /20\. 刷新后复查第 18 步/);
  assert.match(text, /21\. 点击“Clear all”/);
  assert.match(text, /24\. 刷新后复查第 22 步.*No saved events.*prd-4/);
  assert.doesNotMatch(text, /Letters/);
  await screenshot(page, 'record-review-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await screenshot(page, 'record-review-mobile.png');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await panel.getByText('Planned list checks 6 · Record actions 2 · Reloads 2').waitFor();
  assert.match(await failed.innerText(), /Only “Day” should differ/);
  assert.match(await failed.innerText(), /Open record early in “Saved events”/);
  assert.match(await failed.innerText(), /Repeat step 22 after reload.*The list is empty but the expected message is missing/);
  await noOverflow(page);
  await refocus(page, 'get', () => {
    Object.assign(run.verification.coverage[0], { passed: 1, complete: true, journeys: [{ id: 'saved-events', status: 'passed' }] });
  });
  await panel.getByText('Browser checks passed for 1/1 journeys').waitFor();
  assert.equal(await failed.count(), 0);
});

test('record journeys expose separate date descriptions before approval', async t => {
  const run = data('get-waiting');
  run.title = '阅读活动日程';
  run.platforms = ['web'];
  run.questions = [];
  run.status = 'running';
  run.requirements = await createController().assess_requirements(savedEventsSpec('described'));
  assert.equal(run.requirements.readyForReview, true);
  const { page } = await browserPage(t, async input => input.action === 'list' ? fixtures['list-mixed-online'] : success(run));
  await goto(page, runHref(run));
  const panel = page.locator('.requirements');
  await panel.getByText('2 项功能', { exact: true }).click();
  await panel.getByText('查看 17 步核验').click();
  const path = panel.locator('.decision-path[open]');
  assert.match(await path.innerText(), /日期说明 Day #4/);
  assert.match(await path.innerText(), /日期说明 Day #11.*仅“Day”应不同/);
  await path.scrollIntoViewIfNeeded();
  await screenshot(path, 'record-description-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await screenshot(path, 'record-description-mobile.png');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await path.getByText(/Date description Day #4/).first().waitFor();
  await noOverflow(page);
});

test('decision tables distinguish source coverage, planned transitions and real browser evidence', async t => {
  const run = data('get-waiting');
  const controller = createController();
  const { table, request } = bindOptionDetails();
  run.title = '配送选项与费用';
  run.platforms = ['web'];
  const last = table.rows.pop();
  run.requirements = await controller.assess_requirements(request);
  run.questions = run.requirements.questions;
  const { page } = await browserPage(t, async input => input.action === 'list' ? fixtures['list-mixed-online'] : success(run));
  await goto(page, runHref(run));
  const panel = page.locator('.requirements');
  await panel.getByText('1 项待确认').click();
  const model = panel.locator('article').filter({ has: page.locator('.decision-table') });
  await model.getByText('3/4 种组合有唯一且完整的结果').waitFor();
  await model.getByText('没有适用规则').waitFor();
  await model.getByText('补齐规则后再生成验收路径').waitFor();
  assert.match(await model.innerText(), /“加急”已选中.*“礼品包装”已选中/);
  assert.doesNotMatch(await panel.innerText(), /table-[a-f0-9]{16}/);
  table.rows.push(last);
  const ready = await controller.assess_requirements(request);
  await refocus(page, 'get', () => {
    run.requirements = ready;
    run.questions = [];
    run.status = 'running';
  });
  await model.getByText('4/4 种组合有唯一且完整的结果').waitFor();
  await model.getByText(/覆盖 8 个切换方向.*另有 2 条路径核对明细.*0\/4.*4 条尚未执行/).waitFor();
  await model.getByText('查看各组合的预期结果和依据').click();
  await model.getByText('CNY 16.00', { exact: true }).waitFor();
  assert.match(await model.innerText(), /不显示此行/);
  assert.match(await model.innerText(), /prd-5/);
  const matrix = model.getByRole('table', { name: 'Delivery options' });
  assert.equal(await matrix.locator('tbody tr').count(), 4);
  const combined = matrix.locator('tbody tr').last().locator('td');
  assert.deepEqual((await combined.allTextContents()).slice(0,4), ['已选中','已选中','CNY 1.00','CNY 16.00']);
  assert.match(await combined.last().innerText(), /^prd-5\s+按 prd-5 中金额的先后顺序核对 · 合计 → 包装费$/);
  await screenshot(page, 'decision-table-desktop.png');
  const [first, second] = ready.decisionTables[0].web.journeys;
  await refocus(page, 'get', () => {
    run.verification = { coverage: [{ layer: 'web-e2e', expected: 4, passed: 1, complete: false,
      cases: [], features: [], journeys: [{ id: first, status: 'failed', step: 14, reason: 'mismatch' },
        { id: second, status: 'passed' }] }] };
  });
  await model.getByText(/1\/4.*1 条失败.*2 条尚未执行/).waitFor();
  const failed = panel.locator('.decision-path[open]');
  await failed.locator('strong', { hasText: 'CNY 16.00 · prd-5 · 实际结果与预期不符' }).waitFor();
  assert.match(await failed.innerText(), /取消选中“Rush”/);
  assert.match(await failed.innerText(), /“Fees · Wrap”不应显示/);
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await screenshot(page, 'decision-table-mobile.png');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await model.getByText('Business decision tables').waitFor();
  await model.getByText('4/4 combinations have a single complete outcome').waitFor();
  assert.match(await model.innerText(), /Line absent/);
  assert.match(await combined.last().innerText(), /Amounts in order of appearance in prd-5/);
  assert.match(await model.innerText(), /Additional details panel checks \(2\)/);
  assert.match(await failed.innerText(), /Uncheck “Rush”/);
  assert.match(await failed.innerText(), /“Fees · Wrap” should be absent/);
  await noOverflow(page);
  const spec = optionProject();
  const staticOnly = await controller.assess_requirements(spec.request);
  await refocus(page, 'get', () => { run.requirements = staticOnly; });
  await model.getByText('Specification only. No browser controls linked.').waitFor();
  assert.doesNotMatch(await model.innerText(), /journeys|directed changes/);
});

test('requirement-traceability shows pending decisions and missing browser evidence without losing drafts', async t => {
  const run = data('get-waiting');
  const row = {
    id: 'cancel-run', title: '取消执行中的任务', platform: 'web', flowId: 'handle', actor: 'operator',
    expected: '确认后取消，已发布的文件仍然可用', resolved: 1, required: 2, transitions: 6,
    page: { id: 'detail', route: '/?run=:id', states: ['confirm-cancel', 'cancelled'] },
    decisions: { retention: { source: 'confirmed', value: '保留文件' }, conflict: { source: 'open', value: '并发时如何处理？' } },
  };
  run.requirements = { version: 2, pending: 1, rows: [row],
    omissions: ['核实取消请求超时后如何恢复已保存的状态。'],
    scope: { profile: 'store', items: [
      { id: 'orders', label: '订单取消', status: 'included', feature: row.id },
      { id: 'shipping', label: '物流', status: 'excluded', reason: '只交付电子文件', evidence: '不需要物流' },
    ] },
    entryCases: [{ id: 'entry-cancel-run', feature: row.id, route: row.page.route, state: 'confirm-cancel',
      role: 'button', name: '确认结束', within: [{ role: 'dialog' }, { role: 'group', name: '结束任务' }],
      destination: { pageId: 'history', route: '/history' },
      transfer: { feature: 'history-item', state: 'cancelled', carry: [{ key: 'task-id' }] } }],
    reviewCases: [{ id: 'review-store-orders', feature: row.id, challenge: '在另一页更改状态后重试。' }],
  };
  const { page } = await browserPage(t, async input => input.action === 'list' ? fixtures['list-mixed-online'] : success(run));
  await goto(page, runHref(run));
  const form = page.locator('#answer-0');
  await form.fill('保留输入');
  const panel = page.locator('.requirements');
  await panel.getByText('1 项待确认').click();
  await panel.getByText('已明确 1/2 项决策').waitFor();
  await panel.getByText('核实取消请求超时后如何恢复已保存的状态。').waitFor();
  await panel.getByText('领域范围清单').waitFor();
  await panel.getByText(/只交付电子文件/).waitFor();
  await panel.getByText(/dialog → group 结束任务 → button “确认结束”/).waitFor();
  await panel.getByText('/history', { exact: true }).waitFor();
  await panel.getByText(/cancelled · task-id/).waitFor();
  await panel.getByText('独立复核用例').waitFor();
  await panel.getByText('待验证', { exact: true }).waitFor();
  await panel.getByText('尚未执行', { exact: false }).waitFor();
  await refocus(page, 'get', () => {
    row.caseIds = ['cancel-concurrently'];
    row.resolved = 2;
    row.decisions.conflict = { source: 'confirmed', value: '按服务器返回状态处理' };
    run.requirements.ruleCoverage = { linked: 1, missing: 1, excluded: 1 };
    run.requirements.entryCases.push({ id: 'history-result', feature: row.id, route: '/history', state: 'cancelled',
      role: 'heading', name: 'Cancelled', names: { 'zh-CN': '已结束' } },
    { id: 'history-filter', feature: row.id, route: '/history', state: 'cancelled', role: 'button', name: 'Filter' },
    { id: 'show-details', feature: row.id, route: row.page.route, state: 'confirm-cancel', role: 'button', name: 'Details' },
    { id: 'details', feature: row.id, route: row.page.route, state: 'cancelled',
      role: 'dialog', name: '取消详情', names: { en: 'Cancellation details' } });
    row.page.journeys = [{ id: 'review-en', steps: [
      { action: 'observe', control: 'show-details', absent: ['details'] },
      { action: 'click', control: 'show-details' }, { action: 'observe', control: 'details' },
    ] }];
    run.requirements.webCoverage = { features: 1, withControls: 1, controls: 5, inJourneys: 4, missingFeatures: [],
      unvisited: ['history-filter'], journeys: ['cancel-cn', 'cancel-en'].map((id, i) => ({
        id, owner: row.id, locale: i === 0 ? 'zh-CN' : 'en', controls: ['entry-cancel-run', 'history-result'],
      })).concat({ id: 'review-en', owner: row.id, locale: 'en', controls: ['show-details', 'show-details', 'details'],
        absences: [{ step: 1, controls: ['details'] }] }) };
    run.requirements.industry = [{ id: 'tob-approval-version', market: 'tob', sector: '采购审批', status: 'linked',
      challenge: '提交后变更金额或撤回，审批人从旧待办批准。核对生效版本和下游执行次数。', feature: row.id,
      refs: ['journey:withdrawn:executions'] }];
    row.ruleCoverage = { linked: { 'decision:retention': ['success:files-kept'] }, missing: ['decision:conflict'],
      excluded: { 'risk-feedback': '服务端没有独立提示' } };
    run.requirements.pending = 0;
    run.verification = { passed: false, coverage: [
      { layer: 'web-e2e', expected: 5, passed: 4, complete: false, cases: [], features: [{ id: row.id, expected: 3, passed: 2 }],
        journeys: [{ id: 'cancel-cn', status: 'failed', step: 2 }, { id: 'cancel-en', status: 'passed' }],
        rules: [{ id: row.id + '/decision:retention', expected: 2, passed: 1 }] },
      { layer: 'backend', expected: 2, passed: 2, complete: true, cases: [], features: [],
        rules: [{ id: row.id + '/industry:tob-approval-version', expected: 2, passed: 2 }] },
    ], evidence: [{ id: 'application-mutation-tob', passed: false, mutation: {
      rule: 'tob-approval-version', fact: 'executions', file: 'src/orders.mjs', status: 'survived',
    } }, { id: 'browser', passed: false, features: [
      { id: 'cancel-run', pageId: 'detail', state: 'confirm-cancel', caseId: 'cancel-concurrently', entryIds: ['entry-cancel-run'] },
    ] }] };
  });
  await panel.getByText('已明确 2/2 项决策').waitFor();
  await panel.getByText('cancel-concurrently').waitFor();
  await panel.getByText('页面状态 1/2', { exact: false }).waitFor();
  await panel.getByText('场景覆盖', { exact: true }).waitFor();
  const paths = panel.locator('article').filter({ has: page.getByRole('heading', { name: '网页操作路径' }) });
  await paths.getByText('已标注控件的功能 1/1 · 已纳入路径的控件 4/5').waitFor();
  await paths.getByText('确认“Details”可见 · 确认“Cancellation details”不可见', { exact: true }).waitFor();
  assert.match(await paths.innerText(), /点击“Details” → 确认“Cancellation details”可见/);
  await paths.getByText('查看 1 项映射缺口').click();
  await paths.getByText('history-filter', { exact: true }).waitFor();
  await paths.getByText('浏览器实测通过 1/3 条路径').waitFor();
  await paths.getByText('第 2/2 步失败').waitFor();
  await paths.locator('strong', { hasText: '已结束' }).waitFor();
  await paths.getByText('尚未执行', { exact: true }).waitFor();
  await panel.getByText('已关联断言 1 项 · 缺少断言 1 项 · 排除或不适用 1 项').waitFor();
  const industry = panel.locator('li').filter({ hasText: 'journey:withdrawn:executions' });
  assert.match(await industry.innerText(), /服务层 通过 2\/2.*未检出缺陷/s);
  await panel.getByText('查看规则与断言').click();
  await panel.getByText('decision:conflict').waitFor();
  await panel.getByText('缺少断言', { exact: true }).waitFor();
  await panel.getByText('浏览器端到端 通过 1/2').waitFor();
  await panel.getByText('通过 4/5 · 验证未完成', { exact: true }).waitFor();
  await panel.getByText('浏览器端到端 · 功能场景通过 2/3', { exact: true }).waitFor();
  assert.equal(await panel.getByText('入口已验证').count(), 0);
  await refocus(page, 'get', () => { run.verification.evidence.find(e => e.id === 'browser').passed = true; });
  await panel.getByText('入口已验证').waitFor();
  await panel.getByText('cancelled', { exact: true }).waitFor();
  assert.equal(await form.inputValue(), '保留输入');
  await refocus(page, 'get', () => {
    run.requirements.entryCases.push({ id: 'fees', role: 'complementary', name: 'Charges', feature: row.id,
      state: 'confirm-cancel', route: row.page.route });
    row.rule = { entity: 'run', exceptions: [], effects: {}, access: { operator: 'allow' },
      webFacts: { charge: { value: 4025, currency: 'CNY', source: 'prd-2' } } };
    row.page.journeys.push({ id: 'fees-en', steps: [{ action: 'capture' }, { action: 'click' }, { action: 'assert' }] });
    const web = run.requirements.webCoverage;
    web.controls++;
    web.inJourneys++;
    web.journeys.push({ id: 'fees-en', locale: 'en', owner: row.id, controls: ['fees', 'show-details', 'fees'],
      observations: [
        { step: 1, action: 'capture', read: 'amount', currency: 'CNY', label: 'Total', as: 'before' },
        { step: 3, action: 'assert', read: 'amount', currency: 'CNY', label: 'Total', source: 'prd-2',
          expect: { fact: 'charge', plus: 'before' } },
      ], transitions: [{ step: 2, feature: row.id, from: 'draft', to: 'quoted', source: 'prd-1' }] },
    { id: 'older-price', owner: row.id, inactive: true, locale: 'en', controls: ['fees'] });
    run.requirements.webOutcomes = { features: 1, unmapped: [], unvisited: [], noComparison: [],
      compared: [{ feature: row.id, checks: [{ journey: 'cancel-en', step: 1, kind: 'transfer' },
        { journey: 'fees-en', step: 3, kind: 'delta' }] }] };
    run.verification.coverage[0].journeys.push({ id: 'fees-en', status: 'failed', step: 3, reason: 'mismatch' });
    run.verification.evidence.push({ id: 'web-mutation-1', passed: true, mutation: { journeyId: 'review-en', step: 1,
      status: 'killed', rule: 'journey.review-en', fact: 'details', file: '/assets/orders.js' } });
  });
  await paths.getByText('本次计划核对 1 项有来源的结果和 1 次状态变化').waitFor();
  await paths.getByText('浏览器实测通过 1/4 条路径').waitFor();
  await paths.getByText('本次有操作后结果比对的功能 1/1').click();
  await paths.getByText('相关比对路径全部通过的功能 0/1').waitFor();
  await paths.getByText('cancel-en · 第 1 步 / fees-en · 第 3 步').waitFor();
  await paths.getByText('不在本次变更范围').waitFor();
  assert.match(await paths.innerText(), /draft → quoted · prd-1/);
  assert.match(await paths.innerText(), /第 1 步故障注入 · 已检出缺陷 · details/);
  await paths.locator('strong', { hasText: '比第 1 步增加 CNY 40.25 · prd-2 · 实际结果与预期不符' }).waitFor();
  await screenshot(page, 'requirements-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await screenshot(page, 'requirements-mobile.png');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await panel.getByText('Features and acceptance').waitFor();
  await panel.getByText('Domain checklist').waitFor();
  await panel.getByText('Entry verified').waitFor();
  await panel.getByText('Browser checks passed for 1/4 journeys').waitFor();
  await panel.getByText('Planned checks · Source-linked outcomes 1 · State changes 1').waitFor();
  await panel.getByText('Features with planned outcome comparisons in this change 1/1').waitFor();
  await panel.getByText('Features with all comparison journeys passing 0/1').waitFor();
  assert.match(await panel.innerText(), /Fault injection at step 1 · Regression detected/);
  assert.match(await panel.innerText(), /increases by CNY 40.25 from step 1 · prd-2 · The observed result differs/);
  await panel.getByText('Check that “Details” is visible · Check that “Cancellation details” is hidden', { exact: true }).waitFor();
  assert.match(await panel.innerText(), /Click “Details” → Check that “Cancellation details” is visible/);
  await panel.getByText('Failed at step 2/2').waitFor();
  await panel.getByText('4/5 passed · Verification incomplete', { exact: true }).waitFor();
  await panel.getByText('Business rule coverage').waitFor();
  assert.match(await industry.innerText(), /Purchase approval.*Regression missed/s);
  await panel.getByText('Missing assertion', { exact: true }).waitFor();
  await panel.getByText('Retention · User confirmed').waitFor();
  assert.equal(await form.inputValue(), '保留输入');
  await noOverflow(page);
});

test('scope revision preserves the chosen topic, links the new answer and invalidates the earlier digest', async t => {
  const { controller, worker } = await discoveryFixture(t);
  const run = await controller.start({ title: '启动指南', idea: '介绍页提供本地启动和可复制命令',
    scopeTopics: [{ id: 'install', label: '本地启动', challenge: '剪贴板不可用时仍能完整复制' }],
    platforms: ['web'] });
  const runId = run.id;
  await worker.tick();
  const { page } = await browserPage(t, async input => success(await dispatchControl(controller, input)));
  await goto(page, runHref(run));
  for (const answer of ['纳入本地启动与复制命令', '选中文本以便手动复制']) {
    await page.locator('#answer-0').fill(answer);
    await page.getByRole('button', { name: '提交回答并继续' }).click();
    await page.locator('#answer-0').waitFor({ state: 'hidden' });
    await worker.tick();
    await refocus(page, 'get');
  }
  const review = page.locator('.spec-review');
  const previous = (await controller.get({ runId })).requirementsReview.digest;
  const request = { runId, decision: 'revise', expectedDigest: previous, scopeItem: 'install' };
  await assert.rejects(controller.review_requirements({ ...request, feedback: '有变化' }), { status: 400 });
  await assert.rejects(controller.review_requirements({ ...request, scopeItem: 'missing', feedback: '排除这项' }), { status: 400 });
  await page.setViewportSize({ width: 390, height: 844 });
  await review.locator('#spec-topic').selectOption('install');
  assert.ok(await review.getByRole('button', { name: '确认规格并继续' }).isDisabled());
  const feedback = '纳入重复复制后显示已复制的提示。';
  await review.locator('#spec-notes').fill(feedback);
  await refocus(page, 'get');
  assert.equal(await review.locator('#spec-topic').inputValue(), 'install');
  assert.equal(await review.locator('#spec-notes').inputValue(), feedback);
  await noOverflow(page);
  await review.getByRole('button', { name: '退回修改' }).click();
  await review.waitFor({ state: 'hidden' });
  await worker.tick();
  await refocus(page, 'get');
  await review.getByText('确认第 2 版需求规格').waitFor();
  assert.equal(await review.locator('#spec-topic').inputValue(), '');
  const next = (await controller.get({ runId })).requirementsReview;
  assert.notEqual(previous, next.digest);
  assert.equal(next.ledger.filter(s => s.questionId === 'scope-custom-install').length, 2);
  await assert.rejects(controller.review_requirements({ runId, decision: 'approve', expectedDigest: previous }), { status: 409 });
  await review.getByRole('button', { name: '确认规格并继续' }).click();
  await review.waitFor({ state: 'hidden' });
  await worker.tick();
  assert.equal((await controller.get({ runId })).specification.digest, next.digest);
});

test('review-requirements-revision from clarification to a reviewed Git checkpoint', async t => {
  const { controller, worker } = await discoveryFixture(t);
  const run = await controller.start({ title: '本地启动指南', idea: '介绍页提供本地启动和可复制命令', platforms: ['web'] });
  await worker.tick();
  const { page, calls } = await browserPage(t, async input => success(await dispatchControl(controller, input)));
  await goto(page, runHref(run));
  await page.locator('#answer-0').fill('选中文本以便手动复制');
  await page.getByRole('button', { name: '提交回答并继续' }).click();
  await page.getByText('回答已提交', { exact: true }).waitFor();
  await worker.tick();
  await refocus(page, 'get');
  const review = page.locator('.spec-review');
  await review.getByText('确认第 1 版需求规格').waitFor();
  await page.locator('.evidence-heading').getByText('待确认规格', { exact: true }).waitFor();
  await review.getByText('已核对 5 条来源，推导 3 个场景', { exact: false }).waitFor();
  await review.getByText('功能与验收').click();
  await review.getByText('已关联断言 5 项 · 缺少断言 0 项 · 排除或不适用 0 项').waitFor();
  await review.getByText('失败处理 · 来自用户输入').waitFor();
  await review.getByText('写入 clipboard').waitFor();
  await review.getByText('逐条核对来源').click();
  await review.getByText('r1-a1-1', { exact: true }).waitFor();
  await screenshot(page, 'spec-review-desktop.png');
  const notes = review.locator('#spec-notes');
  await notes.fill('重复复制后显示已复制。');
  await refocus(page, 'get');
  assert.equal(await notes.inputValue(), '重复复制后显示已复制。');
  assert.ok(await review.getByRole('button', { name: '确认规格并继续' }).isDisabled());
  await page.setViewportSize({ width: 390, height: 844 });
  await review.getByText('完整结构化规格').click();
  await noOverflow(page);
  await review.getByText('完整结构化规格').click();
  await review.getByRole('button', { name: '退回修改' }).click();
  await review.waitFor({ state: 'hidden' });
  await worker.tick();
  await refocus(page, 'get');
  await review.getByText('确认第 2 版需求规格').waitFor();
  await review.locator('.scope-exceptions').getByText('copy-setup.duplicates', { exact: true }).waitFor();
  await review.getByText('功能与验收').click();
  await review.getByText('重复复制后显示已复制。', { exact: true }).waitFor();
  assert.equal(await notes.inputValue(), '');
  await screenshot(page, 'spec-review-mobile.png');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await noOverflow(page);
  await review.getByRole('button', { name: 'Approve requirements and continue' }).click();
  await review.waitFor({ state: 'hidden' });
  await worker.tick();
  const saved = await controller.get({ runId: run.id });
  const submissions = calls.filter(c => c.action === 'review_requirements');
  assert.deepEqual(submissions.map(c => c.decision), ['revise', 'approve']);
  assert.notEqual(submissions[0].expectedDigest, submissions[1].expectedDigest);
  assert.equal(submissions[1].expectedDigest, saved.specification.digest);
  assert.equal(saved.currentStage, 'design');
  assert.equal(saved.specification.commit, saved.checkpoint);
  assert.equal(saved.artifacts.length, 2);
});
