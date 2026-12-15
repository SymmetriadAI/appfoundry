import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { prototypeBudget } from '../lib/acceptance-policy.mjs';
import { DEFAULT_MODEL, executionGraph, STAGE_GRAPH } from '../lib/catalog.mjs';
import { dispatchControl } from '../lib/control.mjs';
import { createController } from '../lib/engine.mjs';
import { createStore, MAX_ARTIFACT_BYTES } from '../lib/store.mjs';
import { createWorker } from '../lib/worker.mjs';
import { createStageTree, createWorkspace } from '../lib/workspace.mjs';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('debug receives the exact cited screenshot across worktrees even above the console limit', async task => {
  const { controller, store, home } = await fixture(task);
  const { id } = await controller.start({ title: '视觉交接', idea: '核对落地页局部遮挡', platforms: ['web'] });
  const path = 'test-results/appfoundry/landing-en.png';
  const bytes = Buffer.alloc(MAX_ARTIFACT_BYTES + 1, 42);
  let restored = false;
  const worker = createWorker(store, { home, async executeStage({ stage, cwd }) {
    if (stage === 'verify') {
      await mkdir(join(cwd, 'test-results/appfoundry'), { recursive: true });
      await writeFile(join(cwd, path), bytes);
      return { summary: 'CTA obscured', passed: false, result: { review: { findings: [{ kind: 'ui', screenshotPath: path }] } },
        artifacts: [{ path, kind: 'image' }] };
    }
    if (stage === 'debug') {
      assert.deepEqual(await readFile(join(cwd, path)), bytes);
      assert.equal(git(cwd, 'ls-files', '--', path), '');
      restored = true;
    }
    return { summary: stage, questions: [] };
  } });
  for (let turn = 0; turn < 12 && !restored; turn++) await worker.tick();
  assert.ok(restored, (await controller.get({ runId: id })).error);
  assert.deepEqual(Object.keys((await store.read()).uploads ?? {}), []);
});

async function fixture(task) {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-test-'));
  task.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const readRun = async id => controller.get({ runId: id });
  return { home, store, controller, readRun };
}

test('parallel worktree updates survive a failed checkout and clean up only their own trees', async task => {
  const { home } = await fixture(task);
  const run = { id: 'parallel' };
  Object.assign(run, await createWorkspace(home, '', run));
  const start = stage => createStageTree(home, run, stage, run.baseCommit);
  const [first, , second] = await Promise.all([
    start('frontend'),
    assert.rejects(createStageTree(home, run, 'invalid', 'no-such-base'), /Git worktree/),
    start('backend'),
  ]);
  const [third] = await Promise.all([start('integration'), first.close(), second.close()]);
  assert.equal(git(third.path, 'rev-parse', 'HEAD'), run.baseCommit);
  await third.close();
  assert.equal(git(run.workspace, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
});

test('every project uses one graph and rejects retired launch options', async t => {
  const { controller, home } = await fixture(t);
  const request = { title: '日记', idea: '记录日记', platforms: ['web'] };
  for (const platforms of [['web'], ['mobile'], ['web', 'mobile']]) {
    for (const mode of ['new', 'incremental']) {
      const input = { ...request, mode, platforms,
        ...(mode === 'incremental' && { repoPath: home }) };
      const result = await controller.start(input);
      const run = await controller.get({ runId: result.id });
      assert.equal(run.workflow, 'relaxed');
      assert.deepEqual(run.stageGraph, STAGE_GRAPH);
      assert.equal(run.currentStage, 'discovery');
      assert.equal(run.workflowRequest, undefined);
    }
  }
  for (const option of [{ directBuild: 'all' }, ...['auto', 'legacy', 'standard', 'direct', 'relaxed'].map(workflow => ({ workflow }))]) {
    await assert.rejects(controller.startFromSpec({ ...request, ...option }), { status: 400, message: /不支持流程选择/ });
    await assert.rejects(controller.start({ ...request, ...option }), { status: 400, message: /不支持流程选择/ });
  }
});

test('a Web contract without backend ownership integrates the frontend checkpoint directly', async t => {
  const { controller, store, home, readRun } = await fixture(t);
  const request = { title: 'Notebook', idea: 'Local journal', platforms: ['web'], mode: 'new' };
  const { id } = await controller.start(request);
  const web = { ...request, protocolVersion: 33 };
  const stageGraph = executionGraph(web, { backend: [] });
  assert.deepEqual(executionGraph({ ...web, protocolVersion: 32 }, { backend: [] }), STAGE_GRAPH);
  assert.deepEqual(executionGraph({ ...web, mode: 'incremental' }, { backend: [] }), STAGE_GRAPH);
  assert.deepEqual(executionGraph(web, { backend: ['service'] }), STAGE_GRAPH);
  const seen = [];
  const worker = createWorker(store, { home, async executeStage({ stage, cwd, run }) {
    seen.push(stage);
    if (stage === 'frontend') await writeFile(join(cwd, 'frontend.txt'), 'local journal');
    if (stage === 'integration') {
      assert.equal(run.parallelCommits, undefined);
      assert.equal(await readFile(join(cwd, 'frontend.txt'), 'utf8'), 'local journal');
    }
    return { summary: stage, ...(stage === 'contracts' && { stageGraph }), passed: true };
  } });
  for (let tick = 0; tick < 12 && (await readRun(id)).status === 'queued'; tick++) await worker.tick();
  const run = await readRun(id);
  assert.equal(run.status, 'completed', run.error);
  assert.deepEqual(seen, stageGraph.stages.map(node => node.id));
  assert.equal(run.stages.backend.status, 'skipped');
  assert.equal(run.stages.backend.attempt, 0);
  assert.deepEqual(run.stageGraph, stageGraph);
});

test('a stale clarification answer cannot overwrite a newer round with the same question ID', async task => {
  const { home, store, controller, readRun } = await fixture(task);
  const { id: runId } = await controller.start({
    title: '课表计划', idea: '帮助学生组织课程。', platforms: ['web'],
  });
  const worker = createWorker(store, {
    home,
    async executeStage({ run }) {
      const text = run.conversation.length === 0 ? '谁使用这套课表？' : '谁维护这套课表？';
      return { summary: text, questions: [{ id: 'audience', text }] };
    },
  });
  const answer = (expectedRound, text) => dispatchControl(controller, {
    action: 'answer', runId, expectedRound, answers: [{ id: 'audience', answer: text }],
  });

  await worker.tick();
  const first = await readRun(runId);
  await answer(first.conversation.length, '学生');
  await worker.tick();
  const second = await readRun(runId);
  assert.equal(second.status, 'waiting');
  assert.equal(second.questions[0].id, first.questions[0].id);
  assert.notEqual(second.questions[0].text, first.questions[0].text);

  await assert.rejects(answer(first.conversation.length, '重复提交的答案'), { status: 409 });
  assert.deepEqual(await readRun(runId), second);

  const accepted = await answer(second.conversation.length, '教师');
  assert.equal(accepted.status, 'queued');
  assert.deepEqual(accepted.answers.map(item => item.answer), ['学生', '教师']);
});

test('an exhausted repair budget can be extended once for the current failed verification', async task => {
  const { store, controller, readRun } = await fixture(task);
  const { id: runId } = await controller.start({ title: '恢复验收', idea: '修复失败用例', platforms: ['web'], maxRepairs: 0 });
  const startedAt = '2026-12-09T12:04:00.000Z';
  const reportAt = '2026-12-09T12:05:00.000Z';
  await store.transact(state => {
    const run = state.runs[runId];
    Object.assign(run, { next: ['verify'], currentStage: 'verify', status: 'failed', error: '检查失败' });
    Object.assign(run.stages.verify, { status: 'failed', attempt: 9, startedAt });
    run.verification = { passed: false, infrastructure: true, at: reportAt };
  });
  const repair = (expectedVerifyAttempt = 9) => controller.retry({ runId, continueRepair: true, expectedVerifyAttempt });
  await assert.rejects(controller.retry({ runId, continueRepair: true }), { status: 400 });
  await assert.rejects(repair(8), { status: 409 });
  await assert.rejects(repair(), { status: 409 });

  const setReport = verification => store.transact(state => { state.runs[runId].verification = verification; });
  await setReport({ passed: false, at: reportAt, stageAttempt: 8 });
  await assert.rejects(repair(), { status: 409 });
  await setReport({ passed: false, at: '2026-12-09T12:03:00.000Z' });
  await assert.rejects(repair(), { status: 409 });

  await setReport({ passed: false, at: reportAt });
  const attempts = await Promise.allSettled([repair(), repair()]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(result => result.status === 'rejected').reason.status, 409);
  const queued = await readRun(runId);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.currentStage, 'debug');
  assert.equal(queued.repairCount, 0);
  assert.equal(queued.maxRepairs, 1);
  assert.equal(queued.verification.at, reportAt);
  assert.equal(queued.stages.verify.status, 'failed');
  assert.equal(queued.stages.debug.status, 'pending');

  await store.transact(state => {
    const run = state.runs[runId];
    run.status = 'failed';
    run.stages.debug.status = 'failed';
  });
  await assert.rejects(controller.retry({ runId, expectedVerifyAttempt: 9 }), { status: 409 });
  assert.equal((await readRun(runId)).status, 'failed');
  assert.equal((await controller.retry({ runId })).currentStage, 'debug');
});

test('question rounds, model overrides, concurrent implementation, observed failure, repair and delivery', async task => {
  const { home, store, controller, readRun } = await fixture(task);
  const seen = [];
  const concurrent = [];
  let release;
  const parallelStarted = new Promise(resolve => { release = resolve; });
  const run = await controller.start({
    title: '预约计划', idea: '帮助学生预约小组讨论。', platforms: ['web', 'mobile'],
    models: { frontend: { model: 'gpt-6.1-sol', effort: 'high' } },
  });
  const worker = createWorker(store, {
    home,
    async executeStage(input) {
      const { stage, model, cwd, run } = input;
      seen.push([stage, model]);
      if (stage === 'discovery' && run.conversation.length < 2) {
        return { summary: '需要确认受众', questions: [{ id: `q${run.conversation.length}`, text: '谁会使用？' }] };
      }
      if (stage === 'design') {
        await writeFile(join(cwd, 'design.md'), '# 规则');
        return { summary: '有设计规则', artifacts: [{ path: 'design.md', label: '设计规则', kind: 'document' }] };
      }
      if (stage === 'frontend' || stage === 'backend') {
        concurrent.push(stage);
        if (concurrent.length === 2) release();
        await Promise.race([parallelStarted, delay(10_000, undefined, { ref: false }).then(() => { throw new Error('两个并行阶段未同时进入执行'); })]);
        await writeFile(join(cwd, `${stage}.txt`), stage);
      }
      if (stage === 'integration') {
        for (const name of concurrent) assert.equal(await readFile(join(cwd, `${name}.txt`), 'utf8'), name);
      }
      if (stage === 'verify') {
        return { summary: '运行测试', passed: run.repairCount === 2, result: { checks: ['e2e'] } };
      }
      if (stage === 'debug') {
        assert.equal(run.verification.passed, false);
        await writeFile(join(cwd, 'fix.txt'), `repair ${run.repairCount + 1}`);
      }
      return { summary: stage };
    },
  });
  for (let index = 0; index < 2; index++) {
    assert.equal(await worker.tick(), true);
    const waiting = await readRun(run.id);
    assert.equal(waiting.status, 'waiting');
    await assert.rejects(controller.answer({ runId: run.id, answers: [] }), /回答/);
    await controller.answer({ runId: run.id, answers: [{ id: `q${index}`, answer: '学生和老师' }] });
  }
  for (let ticks = 0; ticks < 20 && await worker.tick(); ticks++) {
    // The real worker claims one group per tick.
  }
  const final = await readRun(run.id);
  assert.equal(final.status, 'completed', final.error);
  assert.equal(final.repairCount, 2);
  assert.equal(final.verification.passed, true);
  assert.equal(final.stages.verify.attempt, 3);
  assert.equal(final.stages.debug.attempt, 2);
  assert.equal(final.conversation.length, 2);
  assert.deepEqual(seen.find(([name]) => name === 'frontend')[1], { model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(seen.find(([name]) => name === 'backend')[1], DEFAULT_MODEL);
  assert.equal(git(final.workspace, 'rev-parse', 'HEAD'), final.deliveryCommit);
  assert.equal(await readFile(join(final.workspace, 'fix.txt'), 'utf8'), 'repair 2');
  const design = final.artifacts.find(({ stage }) => stage === 'design');
  assert.equal((await controller.artifact({ runId: final.id, artifactId: design.id })).content, '# 规则');
});

test('incremental work preserves original HEAD and reuses checked-in design, and retries only failed parallel work', async task => {
  const { home, store, controller, readRun } = await fixture(task);
  const original = join(home, 'inputs', 'original');
  await mkdir(original, { recursive: true });
  git(original, 'init', '-b', 'main');
  await writeFile(join(original, 'DESIGN.md'), 'already implemented design');
  git(original, 'add', '--', 'DESIGN.md');
  git(original, '-c', 'commit.gpgSign=false', '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'App');
  const base = git(original, 'rev-parse', 'HEAD');
  const run = await controller.start({
    title: '增量功能', idea: '新增导出操作', mode: 'incremental', repoPath: original, platforms: ['web'],
  });
  let frontend = 0;
  let backend = 0;
  const worker = createWorker(store, {
    home, importRoots: join(home, 'inputs'),
    async executeStage({ stage, cwd }) {
      assert.equal(await readFile(join(cwd, 'DESIGN.md'), 'utf8'), 'already implemented design');
      if (stage === 'frontend') {
        frontend++;
        await writeFile(join(cwd, 'export.txt'), 'new feature');
      }
      if (stage === 'backend' && ++backend === 1) throw new Error('parallel unit failed');
      return { summary: stage, passed: true };
    },
  });
  for (let ticks = 0; ticks < 20 && await worker.tick(); ticks++) { /* Drive the worker until the queue is idle. */ }
  const failed = await readRun(run.id);
  assert.equal(failed.status, 'failed', failed.error);
  assert.equal(failed.stages.frontend.status, 'succeeded');
  assert.equal(failed.stages.backend.status, 'failed');
  assert.equal(failed.stages.integration.attempt, 0);
  const { frontend: saved } = (await store.read()).runs[run.id].parallelCommits;
  assert.match(saved, /^[a-f0-9]{40,64}$/);
  assert.equal(failed.baseCommit, base);
  await controller.retry({ runId: run.id });
  for (let ticks = 0; ticks < 20 && await worker.tick(); ticks++) { /* Drive the worker until the queue is idle. */ }
  const final = await readRun(run.id);
  assert.equal(final.status, 'completed', final.error);
  assert.equal(frontend, 1);
  assert.equal(backend, 2);
  assert.equal((await store.read()).runs[run.id].parallelCommits.frontend, saved);
  assert.equal(final.stages.integration.attempt, 1);
  assert.equal(git(original, 'rev-parse', 'HEAD'), base);
  assert.equal(git(original, 'status', '--porcelain'), '');
  assert.equal(await readFile(join(final.workspace, 'export.txt'), 'utf8'), 'new feature');
});

test('workers share a lease and a cancelled stage cannot publish results', async task => {
  const { home, store, controller, readRun } = await fixture(task);
  const run = await controller.start({ title: 'Cancel', idea: 'Cancel active stage', platforms: ['web'] });
  let release;
  let start;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { start = resolve; });
  const worker = createWorker(store, {
    home,
    async executeStage() {
      start();
      await gate;
      return { summary: 'must be discarded', questions: [{ id: 'q', text: 'Question' }] };
    },
  });
  const second = createWorker(createStore({ home, url: '', key: '' }), {
    home, executeStage: () => assert.fail('second worker should not claim the same stage'),
  });
  const ticking = worker.tick();
  await Promise.race([entered, ticking.then(() => assert.fail('early stage failure'))]);
  assert.equal(await second.tick(), false);
  await controller.cancel({ runId: run.id });
  release();
  await ticking;
  const cancelled = await readRun(run.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.questions, []);
  assert.equal(cancelled.stages.discovery.status, 'skipped');
});

const readers = { id: 'reader', name: '读者', needs: ['查看文章'] };
const openFlow = {
  id: 'open-article', platform: 'web', audienceId: 'reader',
  trigger: '选择一篇文章', steps: ['打开文章'], success: '标题出现', edgeCases: ['文章不可用时提供反馈'],
};

test('confirmed chat scope is committed before design and reused after a failure', async task => {
  const { home, store, controller, readRun } = await fixture(task);
  const productMarkdown = '# 确认产品规格\n\n选择文章后显示标题。';
  const brief = { version: 1, audiences: [readers], flows: [openFlow] };
  const request = {
    title: '读者工具', platforms: ['web'], requestId: '7c6dbd0e-63ac-4fa1-9a70-c13a8bda6fc5',
    spec: { productMarkdown, brief, revision: 2 },
  };
  const [run, repeated] = await Promise.all([
    controller.startFromSpec(request), controller.startFromSpec(request),
  ]);
  assert.equal(run.id, repeated.id);
  assert.equal(run.currentStage, 'design');
  assert.equal(run.stages.discovery.attempt, 0);
  assert.equal(run.stages.discovery.status, 'succeeded');
  assert.equal(run.specification.revision, 2);
  assert.equal(run.pendingSpec, undefined);
  await assert.rejects(
    controller.startFromSpec({ ...request, spec: { ...request.spec, productMarkdown: '# Different product' } }),
    error => error.status === 409,
  );

  const received = [];
  const checkpoints = [];
  const worker = createWorker(store, {
    home,
    async executeStage({ stage, cwd, run }) {
      received.push(stage);
      if (stage === 'design') {
        assert.equal(await readFile(join(cwd, '.appfoundry', 'PRODUCT.md'), 'utf8'), productMarkdown);
        assert.deepEqual(JSON.parse(await readFile(join(cwd, '.appfoundry', 'brief.json'), 'utf8')), brief);
        checkpoints.push(run.specification.commit);
        if (received.length === 1) throw new Error('design needs retry');
      }
      return { summary: stage, passed: true };
    },
  });
  assert.equal(await worker.tick(), true);
  const failed = await readRun(run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'design needs retry');
  assert.equal(failed.artifacts.length, 2);
  assert.deepEqual((await store.read()).uploads, {});
  assert.equal(failed.checkpoint, failed.specification.commit);
  assert.deepEqual(failed.events.map(event => event.type), ['spec-accepted', 'spec-saved', 'stage-start', 'stage-error']);
  assert.equal((await store.read()).runs[run.id].pendingSpec, undefined);

  const product = failed.artifacts.find(({ path }) => path === '.appfoundry/PRODUCT.md');
  assert.equal((await controller.artifact({ runId: run.id, artifactId: product.id })).content, productMarkdown);
  await controller.retry({ runId: run.id });
  for (let ticks = 0; ticks < 20 && await worker.tick(); ticks++) { /* Drive the worker until the queue is idle. */ }
  const final = await readRun(run.id);
  assert.equal(final.status, 'completed', final.error);
  assert.equal(final.stages.discovery.attempt, 0);
  assert.equal(final.artifacts.filter(({ stage }) => stage === 'discovery').length, 2);
  assert.deepEqual(received.slice(0, 2), ['design', 'design']);
  assert.equal(received.includes('discovery'), false);
  assert.deepEqual(checkpoints, [final.specification.commit, final.specification.commit]);
  assert.equal(git(final.workspace, 'rev-parse', 'HEAD'), final.deliveryCommit);
});

test('confirmed incremental scope retains historical flows and rejects a stale pinned HEAD', async task => {
  const { home, store, controller, readRun } = await fixture(task);
  const repoPath = join(home, 'inputs', 'existing-app');
  await mkdir(join(repoPath, '.appfoundry'), { recursive: true });
  const mobileFlow = { ...openFlow, id: 'open-native', platform: 'mobile' };
  const baseBrief = { version: 1, audiences: [readers], flows: [openFlow, mobileFlow] };
  const originalBrief = JSON.stringify(baseBrief);
  await writeFile(join(repoPath, '.appfoundry', 'brief.json'), originalBrief);
  git(repoPath, 'init', '-q', '-b', 'main');
  git(repoPath, 'add', '--', '.appfoundry/brief.json');
  const commit = message => git(repoPath, '-c', 'commit.gpgsign=false', '-c', 'user.name=Test',
    '-c', 'user.email=test@localhost', 'commit', '-qm', message);
  commit('Base project');
  const firstHead = git(repoPath, 'rev-parse', 'HEAD');
  await writeFile(join(repoPath, 'README.md'), '# Existing application');
  git(repoPath, 'add', '--', 'README.md');
  commit('Repository advanced');
  const base = git(repoPath, 'rev-parse', 'HEAD');

  const newFlow = { ...openFlow, id: 'share-article', trigger: '点击分享', success: '生成文章链接' };
  const params = {
    mode: 'incremental', repoPath, title: '增加文章分享', platforms: ['web'],
    spec: {
      productMarkdown: '# 增加文章分享',
      brief: { version: 1, audiences: [], flows: [newFlow], changedFlowIds: [newFlow.id] },
    },
  };
  let calls = 0;
  const worker = createWorker(store, {
    home, importRoots: join(home, 'inputs'),
    async executeStage({ stage, cwd }) {
      calls++;
      assert.equal(stage, 'design');
      const brief = JSON.parse(await readFile(join(cwd, '.appfoundry', 'brief.json'), 'utf8'));
      assert.deepEqual(brief, { ...baseBrief, flows: [...baseBrief.flows, newFlow], changedFlowIds: [newFlow.id] });
      return { summary: stage };
    },
  });

  const stale = await controller.startFromSpec({ ...params, expectedBaseCommit: firstHead });
  await worker.tick();
  const failed = await readRun(stale.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /HEAD 已变化/);
  assert.equal(failed.stages.design.attempt, 0);
  assert.equal(calls, 0);

  const accepted = await controller.startFromSpec({ ...params, expectedBaseCommit: base });
  await worker.tick();
  const result = await readRun(accepted.id);
  assert.equal(calls, 1);
  assert.equal(result.currentStage, 'screens', result.error);
  assert.equal(result.baseCommit, base);
  assert.notEqual(result.specification.commit, base);
  assert.equal(git(repoPath, 'rev-parse', 'HEAD'), base);
  assert.equal(await readFile(join(repoPath, '.appfoundry', 'brief.json'), 'utf8'), originalBrief);
});

test('stale model edits are atomic, idempotent, and do not remove other stages', async t => {
  const { controller, readRun } = await fixture(t);
  const { id: runId } = await controller.start({ title: '模型设置', idea: '并发编辑', platforms: ['web'] });
  const a = { model: 'first', effort: 'high' };
  const b = { model: 'second', effort: 'low' };
  const save = (models, expectedModels) => controller.models(expectedModels
    ? { runId, changes: models, expectedModels } : { runId, models });
  await save({ design: a }, {});
  await save({ design: a }, {});
  await assert.rejects(save({ frontend: a, design: b }, {}), { status: 409 });
  assert.deepEqual((await readRun(runId)).models, { design: a });
  await save({ frontend: a }, {});
  await assert.rejects(save({}, { design: b }), { status: 409 });
  await save({}, { design: a });
  assert.deepEqual((await readRun(runId)).models, { frontend: a });
  await save({});
  assert.deepEqual((await readRun(runId)).models, {});
  await assert.rejects(controller.cancel({ runId, expectedStatus: 'failed' }), { status: 409 });
  assert.equal((await readRun(runId)).status, 'queued');
});

async function queueDelivery(task) {
  const context = await fixture(task);
  const { controller, store, home, readRun } = context;
  const { id } = await controller.start({ title: '交付检查', idea: '交付已验证的项目。', platforms: ['web'] });
  const worker = createWorker(store, { home, async executeStage({ stage }) {
    return { summary: stage, passed: true };
  } });
  for (let count = 0; count < 15 && (await readRun(id)).currentStage !== 'delivery'; count++) await worker.tick();
  const run = await readRun(id);
  assert.equal(run.currentStage, 'delivery', run.error ?? run.stages[run.currentStage]?.summary);
  return { ...context, run };
}

async function writeDelivery({ stage, cwd }) {
  assert.equal(stage, 'delivery');
  await mkdir(join(cwd, '.appfoundry'), { recursive: true });
  const path = '.appfoundry/DELIVERY.md';
  await writeFile(join(cwd, path), '交付说明');
  return { summary: '完成交付', artifacts: [{ path, label: '说明' }] };
}

test('a stale pass forces fresh verification and a rejected review cannot release delivery', async task => {
  const { store, home, run, readRun, controller } = await queueDelivery(task);
  await store.transact(state => { state.runs[run.id].verification.stageAttempt--; });
  const started = [];
  const worker = createWorker(store, { home, async executeStage({ stage }) {
    started.push(stage);
    return { summary: stage, passed: true, result: { commandsPassed: true, review: { passed: false } } };
  } });
  await worker.tick();
  const failed = await readRun(run.id);
  assert.deepEqual(started, ['verify']);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /验收结论/);
  assert.equal(failed.deliveryCommit, null);
  assert.equal(failed.stages.delivery.attempt, 0);
  await controller.retry({ runId: run.id });
  const retry = createWorker(store, { home, async executeStage({ stage }) {
    started.push(stage);
    return { summary: stage, passed: true };
  } });
  await retry.tick();
  await retry.tick();
  assert.deepEqual(started, ['verify', 'verify', 'delivery']);
  assert.equal((await readRun(run.id)).status, 'completed');
});

test('cancelling after the delivery checkpoint but before publication keeps the original workspace', async task => {
  const { home, store, controller, run, readRun } = await queueDelivery(task);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const worker = createWorker({
    ...store,
    async putArtifact(...args) {
      await store.putArtifact(...args);
      entered.resolve();
      await release.promise;
    },
  }, { home, executeStage: writeDelivery });
  const ticking = worker.tick();
  try {
    await entered.promise;
    assert.equal((await controller.cancel({ runId: run.id })).status, 'cancelled');
  } finally {
    release.resolve();
    await ticking;
  }
  const cancelled = await readRun(run.id);
  assert.equal(cancelled.deliveryCommit, null);
  assert.equal(cancelled.artifacts.length, 0);
  assert.equal(git(run.workspace, 'branch', '--show-current'), 'main');
  assert.equal(git(run.workspace, 'rev-parse', 'HEAD'), run.baseCommit);
  assert.equal(git(run.workspace, 'branch', '--list', 'appfoundry/*'), '');
});

test('reserved delivery rejects cancellation and completes the same checkout after worker shutdown', async task => {
  const { home, store, controller, run, readRun } = await queueDelivery(task);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const stop = new AbortController();
  let paused = false;
  const worker = createWorker({
    ...store,
    async transact(update) {
      const result = await store.transact(update);
      if (!paused && (await store.read()).runs[run.id].pendingDelivery) {
        paused = true;
        entered.resolve();
        await release.promise;
      }
      return result;
    },
  }, { home, executeStage: writeDelivery });
  const ticking = worker.tick(stop.signal);
  try {
    await entered.promise;
    assert.equal((await readRun(run.id)).finalizingDelivery, true);
    await assert.rejects(controller.cancel({ runId: run.id }), { status: 409 });
    stop.abort();
  } finally {
    release.resolve();
    await ticking;
  }
  const checkout = git(run.workspace, 'rev-parse', 'HEAD');
  assert.equal(git(run.workspace, 'branch', '--show-current'), 'appfoundry/' + run.id.slice(0, 8));
  assert.equal((await readRun(run.id)).status, 'queued');
  await assert.rejects(controller.cancel({ runId: run.id }), { status: 409 });
  await writeFile(join(run.workspace, 'notes.txt'), '保留交付后的本地笔记');
  const resumed = createWorker(store, { home, executeStage: () => assert.fail('delivery must reuse its saved result') });
  assert.equal(await resumed.tick(), true);
  const delivered = await readRun(run.id);
  assert.equal(delivered.status, 'completed');
  assert.equal(delivered.deliveryCommit, checkout);
  assert.equal(delivered.finalizingDelivery, undefined);
  assert.equal(delivered.pendingDelivery, undefined);
  assert.equal(delivered.artifacts.length, 1);
  assert.equal(delivered.stages.delivery.summary, '完成交付');
  assert.equal(await readFile(join(run.workspace, 'notes.txt'), 'utf8'), '保留交付后的本地笔记');
});

test('a refused checkout leaves existing local files intact and the failed run can be ended', async task => {
  const { home, store, controller, run, readRun } = await queueDelivery(task);
  await writeFile(join(run.workspace, '.git/info/exclude'), '.appfoundry/\n');
  await mkdir(join(run.workspace, '.appfoundry'));
  await writeFile(join(run.workspace, '.appfoundry/DELIVERY.md'), '外部笔记');
  await createWorker(store, { home, executeStage: writeDelivery }).tick();
  const failed = await readRun(run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.finalizingDelivery, undefined);
  assert.equal(git(run.workspace, 'branch', '--show-current'), 'main');
  assert.equal(await readFile(join(run.workspace, '.appfoundry/DELIVERY.md'), 'utf8'), '外部笔记');
  assert.equal((await controller.cancel({ runId: run.id, expectedStatus: 'failed' })).status, 'cancelled');
});

test('incremental checkpoints retain ignored protocol artifacts and prototype sources across detached worktrees', async task => {
  const { home, store, controller, readRun } = await fixture(task);
  const source = join(home, 'source');
  await mkdir(source);
  git(source, 'init', '-b', 'main');
  await writeFile(join(source, '.gitignore'), '.appfoundry/\n');
  git(source, 'add', '.gitignore');
  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Baseline');
  const { id } = await controller.start({ title: '增量规格', idea: '在原仓库基础上添加编目页。', mode: 'incremental', platforms: ['web'], repoPath: source });
  const product = '.appfoundry/PRODUCT.md';
  const html = '.appfoundry/prototype/library.html';
  const worker = createWorker(store, {
    home, importRoots: home,
    async executeStage({ stage, cwd }) {
      if (stage === 'discovery') {
        await mkdir(join(cwd, '.appfoundry'));
        await writeFile(join(cwd, product), '产品规格');
        await writeFile(join(cwd, '.appfoundry/scratch.md'), '临时笔记');
        return { summary: stage, artifacts: [{ path: product, label: '规格' }] };
      }
      assert.equal(await readFile(join(cwd, product), 'utf8'), '产品规格');
      if (stage === 'prototype') {
        await mkdir(join(cwd, '.appfoundry/prototype'));
        await writeFile(join(cwd, html), '<h1>编目</h1>');
        return { summary: stage, checkpointPaths: [html] };
      }
      if (stage === 'contracts') assert.equal(await readFile(join(cwd, html), 'utf8'), '<h1>编目</h1>');
      return { summary: stage, passed: true };
    },
  });
  for (let ticks = 0; ticks < 15 && await worker.tick(); ticks++) { /* Drive the worker until the queue is idle. */ }
  const final = await readRun(id);
  assert.equal(final.status, 'completed', final.error);
  assert.equal(git(final.workspace, 'ls-tree', '-r', '--name-only', final.deliveryCommit, '--', '.appfoundry'), [product, html].join('\n'));
  assert.equal(git(source, 'ls-files'), '.gitignore');
  assert.equal((await controller.artifact({ runId: id, artifactId: final.artifacts[0].id })).content, '产品规格');
});

test('delivery can resume an acknowledged reservation whose response was lost before checkout', async task => {
  const { home, store, controller, run, readRun } = await queueDelivery(task);
  let dropResponse = true;
  const worker = createWorker({
    ...store,
    async transact(update) {
      const result = await store.transact(update);
      if (dropResponse && (await store.read()).runs[run.id].pendingDelivery) {
        dropResponse = false;
        throw new Error('Lost reservation response');
      }
      return result;
    },
  }, { home, executeStage: writeDelivery });
  await worker.tick();
  const failed = await readRun(run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.finalizingDelivery, true);
  assert.equal(git(run.workspace, 'branch', '--show-current'), 'main');
  await controller.retry({ runId: run.id });
  const resumed = createWorker(store, { home, executeStage: () => assert.fail('must reuse the reserved commit') });
  await resumed.tick();
  const completed = await readRun(run.id);
  assert.equal(completed.status, 'completed', completed.error);
  assert.equal(completed.deliveryCommit, git(run.workspace, 'rev-parse', 'HEAD'));
  assert.equal(completed.artifacts.length, 1);
  assert.deepEqual((await store.read()).uploads, {});
});

test('review gates are unique, stable across retries, and direction applies to new Web projects', async t => {
  const { controller } = await fixture(t);
  const input = { title: 'Choose direction', idea: 'An original notebook', platforms: ['web'],
    requestId: 'cc74ae2a-a56b-45ad-b87b-f1687632d2ca', reviewGates: ['prototype', 'direction'] };
  const created = await controller.start(input);
  assert.equal((await controller.start({ ...input, reviewGates: ['direction', 'prototype'] })).id, created.id);
  for (const patch of [{ reviewGates: ['direction', 'direction'] }, { reviewGates: ['unknown'] },
    { mode: 'incremental', repoPath: tmpdir() }, { platforms: ['mobile'] }]) {
    await assert.rejects(controller.start({ ...input, ...patch }), { status: 400 });
  }
});

test('legacy projects retain the single revision and ignore an inflated budget', () => {
  assert.deepEqual(prototypeBudget({ protocolVersion: 33, prototypeReview: { revisionUsed: true, revisionLimit: 8 } }),
    { revisionCount: 1, revisionLimit: 1 });
});

test('prototype review pauses after checkpoint and verifies the attempt before revision and approval', async task => {
  const { home, store, controller, readRun } = await fixture(task);
  const input = { title: '原型确认', idea: '检视首屏层次', platforms: ['web'], reviewGates: ['prototype'],
    requestId: 'b592ed32-51a3-4926-b224-7c74e3997dd9' };
  const run = await controller.start(input);
  assert.equal((await controller.start(input)).id, run.id);
  await assert.rejects(controller.start({ ...input, reviewGates: [] }), { status: 409 });
  const stages = [];
  const worker = createWorker(store, { home, async executeStage({ run: current, stage, cwd }) {
    stages.push(stage);
    if (stage !== 'prototype') return { summary: '完成', questions: [] };
    const source = '.appfoundry/prototype/review.json';
    const variant = current.prototypeReview?.feedback || '首版';
    await mkdir(join(cwd, '.appfoundry/prototype'), { recursive: true });
    await writeFile(join(cwd, source), JSON.stringify({ variant }));
    const image = '.appfoundry/prototype/home-desktop.png';
    await writeFile(join(cwd, image), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nksAAAAASUVORK5CYII=', 'base64'));
    return { summary: variant, questions: [], artifacts: [{ path: source }, { path: image }], prototypeGate: true };
  } });
  for (let stage = 0; stage < 4; stage++) await worker.tick();
  const first = await readRun(run.id);
  assert.equal(first.status, 'waiting');
  assert.equal(first.stages.prototype.status, 'waiting');
  assert.equal(first.stages.contracts.status, 'pending');
  assert.ok(first.checkpoint);
  assert.equal((await controller.artifact({ runId: run.id, artifactId: first.artifacts[0].id })).content, '{"variant":"首版"}');
  await worker.tick();
  assert.equal(stages.at(-1), 'prototype');
  const decide = (expectedAttempt, decision, feedback) => dispatchControl(controller, {
    action: 'review_prototype', runId: run.id, expectedAttempt, decision, feedback,
  });
  await store.transact(state => { state.runs[run.id].artifacts = state.runs[run.id].artifacts.filter(file => file.kind !== 'image'); });
  await assert.rejects(decide(first.prototypeReview.attempt, 'approve'), /缺少可预览/);
  await assert.rejects(controller.answer({ runId: run.id, answers: [] }), { status: 409 });
  const revision = await decide(first.prototypeReview.attempt, 'revise', '主操作提到首屏');
  assert.equal(revision.currentStage, 'prototype');
  await worker.tick();
  const revised = await readRun(run.id);
  assert.equal(revised.status, 'waiting');
  assert.equal(revised.prototypeReview.revisionUsed, true);
  assert.notEqual(revised.checkpoint, first.checkpoint);
  await assert.rejects(decide(first.prototypeReview.attempt, 'approve'), { status: 409 });
  assert.equal(revised.prototypeReview.revisionLimit, 3);
  assert.equal(revised.prototypeReview.revisionCount, 1);
  let latest = revised;
  for (const count of [2, 3]) {
    const feedback = '保留笔触，优化手机端第' + count + '处遮挡';
    const submitted = await decide(latest.prototypeReview.attempt, 'revise', feedback);
    assert.equal(submitted.prototypeReview.feedback, feedback);
    await assert.rejects(decide(latest.prototypeReview.attempt, 'revise', feedback), { status: 409 });
    await worker.tick();
    latest = await readRun(run.id);
    assert.equal(latest.prototypeReview.feedback, undefined);
    assert.equal(latest.prototypeReview.revisionCount, count);
    assert.equal(latest.stages.prototype.summary, feedback);
    assert.equal(latest.status, 'waiting');
  }
  await assert.rejects(decide(latest.prototypeReview.attempt, 'revise', '第四轮反馈'), { status: 409 });
  const approvals = await Promise.allSettled([
    decide(latest.prototypeReview.attempt, 'approve'), decide(latest.prototypeReview.attempt, 'approve'),
  ]);
  assert.equal(approvals.filter(outcome => outcome.status === 'fulfilled').length, 1);
  await worker.tick();
  assert.equal(stages.at(-1), 'contracts');
  assert.equal((await readRun(run.id)).prototypeReview.revisionCount, 3);
});

test('a failed progress write or queue advancement preserves finished parallel stages', async t => {
  const { home, store, controller, readRun } = await fixture(t);
  const { id } = await controller.start({ title: '恢复并行任务', idea: '测试两个阶段的交接', platforms: ['web'] });
  const injected = new Set();
  const calls = [];
  const worker = createWorker({ ...store, transact(update) {
    return store.transact(state => {
      const result = update(state);
      const run = state.runs[id];
      const key = run.events.at(-1)?.message === '测试进度事件' ? 'progress' :
        run.next?.[0] === 'integration' && run.status === 'queued' ? 'advance' : null;
      if (key && !injected.has(key)) {
        injected.add(key);
        throw new Error('Transient write failure');
      }
      return result;
    });
  } }, { home, async executeStage({ stage, onEvent }) {
    calls.push(stage);
    if (stage === 'frontend') await onEvent({ message: '测试进度事件' });
    return { summary: stage, passed: true };
  } });
  for (let i = 0; i < 16 && await worker.tick(); i++) { /* Process through delivery and recovery. */ }
  assert.deepEqual([...injected].sort(), ['advance', 'progress']);
  assert.equal((await readRun(id)).status, 'completed');
  for (const stage of ['frontend', 'backend']) assert.equal(calls.filter(id => id === stage).length, 1);
});

test('lease expiry during upload leaves only the retried checkpoint visible and collectible bytes isolated', async t => {
  const { home, store, controller, readRun } = await fixture(t);
  const { id } = await controller.start({ title: '交接', idea: '恢复中断的规格上传', platforms: ['web'] });
  const executeStage = async ({ cwd, run }) => {
    await writeFile(join(cwd, 'scope.md'), 'revision ' + run.stages.discovery.attempt);
    return { summary: 'scope', artifacts: [{ path: 'scope.md' }] };
  };
  let interrupted;
  await createWorker({
    ...store,
    async putArtifact(runId, key, ...args) {
      await store.putArtifact(runId, key, ...args);
      interrupted = key;
      await store.transact(state => {
        state.runs[id].lease.expiresAt = 1;
        state.uploads[key].at = 1;
      });
    },
  }, { home, executeStage }).tick();
  const first = await readRun(id);
  assert.equal(first.status, 'queued');
  assert.deepEqual(first.artifacts, []);
  assert.ok(await store.getArtifact(id, interrupted));
  await createWorker(store, { home, executeStage }).tick();
  const current = await readRun(id);
  assert.equal(current.currentStage, 'design');
  assert.equal(current.artifacts.length, 1);
  assert.equal(current.artifacts[0].stageAttempt, 2);
  assert.equal((await controller.artifact({ runId: id, artifactId: current.artifacts[0].id })).content, 'revision 2');
  assert.equal(await store.getArtifact(id, interrupted), null);
  assert.deepEqual((await store.read()).uploads, {});
});

test('upload maintenance cleans abandoned transfers after cancellation and retains published artifacts', async t => {
  const { home, store, controller } = await fixture(t);
  const { id } = await controller.start({ title: '取消上传', idea: '检查产物回收', platforms: ['web'] });
  for (const key of ['abandoned', 'published']) await store.putArtifact(id, key, Buffer.from(key), 'text/plain');
  await store.transact(state => {
    const run = state.runs[id];
    run.status = 'cancelled';
    run.lease = { token: 'old', expiresAt: 1 };
    run.artifacts.push({ id: 'published' });
    state.uploads = Object.fromEntries(['abandoned', 'published'].map(key => [key, { runId: id, token: 'old', at: 1 }]));
  });
  assert.equal(await createWorker(store, { home }).tick(), false);
  assert.equal(await store.getArtifact(id, 'abandoned'), null);
  assert.equal(Buffer.from((await store.getArtifact(id, 'published')).bytes).toString(), 'published');
  assert.deepEqual((await store.read()).uploads, {});
});

test('a transient lease renewal retries before expiry while the same stage continues', async t => {
  const { home, store, controller, readRun } = await fixture(t);
  const { id } = await controller.start({ title: '续租重试', idea: '等待长任务完成', platforms: ['web'] });
  const recovered = Promise.withResolvers();
  let renewals = 0;
  const worker = createWorker({ ...store, transact(update) {
    return store.transact(state => {
      const result = update(state);
      if (typeof result === 'number' && result === state.runs[id].lease?.expiresAt) {
        renewals++;
        if (renewals === 1) throw new Error('Transient heartbeat failure');
        recovered.resolve();
      }
      return result;
    });
  } }, { home, async executeStage({ signal }) {
    const timer = new AbortController();
    try {
      const timeout = delay(18_000, undefined, { signal: AbortSignal.any([signal, timer.signal]) }).then(() => {
        throw new Error('Expected the lease to renew during this stage');
      });
      await Promise.race([recovered.promise, timeout]);
      signal.throwIfAborted();
    } finally {
      timer.abort();
    }
    return { summary: '已完成需求澄清' };
  } });
  await worker.tick();
  assert.equal(renewals, 2);
  const run = await readRun(id);
  assert.equal(run.stages.discovery.status, 'succeeded');
  assert.equal(run.stages.discovery.attempt, 1);
});
