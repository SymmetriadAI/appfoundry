import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_MODEL } from '../lib/catalog.mjs';
import { dispatchControl } from '../lib/control.mjs';
import { createController } from '../lib/engine.mjs';
import { createStore } from '../lib/store.mjs';
import { createWorker } from '../lib/worker.mjs';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function fixture(task) {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-test-'));
  task.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const readRun = async id => controller.get({ runId: id });
  return { home, store, controller, readRun };
}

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
        await Promise.race([parallelStarted, delay(1000).then(() => { throw new Error('实现被串行执行'); })]);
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
  for (let ticks = 0; ticks < 20 && await worker.tick(); ticks++) {}
  const failed = await readRun(run.id);
  assert.equal(failed.status, 'failed', failed.error);
  assert.equal(failed.stages.frontend.status, 'succeeded');
  assert.equal(failed.stages.backend.status, 'failed');
  assert.equal(failed.baseCommit, base);
  await controller.retry({ runId: run.id });
  for (let ticks = 0; ticks < 20 && await worker.tick(); ticks++) {}
  const final = await readRun(run.id);
  assert.equal(final.status, 'completed', final.error);
  assert.equal(frontend, 1);
  assert.equal(backend, 2);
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
  assert.equal(failed.checkpoint, failed.specification.commit);
  assert.deepEqual(failed.events.map(event => event.type), ['spec-accepted', 'spec-saved', 'stage-start', 'stage-error']);
  assert.equal((await store.read()).runs[run.id].pendingSpec, undefined);

  const product = failed.artifacts.find(({ path }) => path === '.appfoundry/PRODUCT.md');
  assert.equal((await controller.artifact({ runId: run.id, artifactId: product.id })).content, productMarkdown);
  await controller.retry({ runId: run.id });
  for (let ticks = 0; ticks < 20 && await worker.tick(); ticks++) {}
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
  assert.equal(run.currentStage, 'delivery');
  return { ...context, run };
}

async function writeDelivery({ stage, cwd }) {
  assert.equal(stage, 'delivery');
  await mkdir(join(cwd, '.appfoundry'), { recursive: true });
  const path = '.appfoundry/DELIVERY.md';
  await writeFile(join(cwd, path), '交付说明');
  return { summary: '完成交付', artifacts: [{ path, label: '说明' }] };
}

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
  for (let ticks = 0; ticks < 15 && await worker.tick(); ticks++) {}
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
});
