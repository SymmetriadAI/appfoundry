import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { dispatchControl } from '../lib/control.mjs';
import { createController } from '../lib/engine.mjs';
import { createStore } from '../lib/store.mjs';
import { createWorker } from '../lib/worker.mjs';

const confirmed = {
  title: 'Confirmed MCP brief',
  platforms: ['web'],
  spec: {
    revision: 2,
    productMarkdown: '# Product\n\nReaders can open an article and see its title.',
    brief: {
      version: 1,
      audiences: [{ id: 'reader', name: 'Reader', needs: ['Open an article'] }],
      flows: [{
        id: 'open-article', platform: 'web', audienceId: 'reader',
        trigger: 'Reader selects an article', steps: ['Open the article'],
        success: 'The title appears', edgeCases: ['Missing article shows a clear error'],
      }],
    },
  },
};

test('Codex-compatible stdio client can start and read a durable run', async task => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-mcp-'));
  const client = new Client({ name: 'appfoundry-test', version: '1.0.0' });
  task.after(async () => {
    await client.close();
    await rm(home, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../bin/mcp.mjs', import.meta.url))],
    env: {
      ...process.env,
      APPFOUNDRY_HOME: home,
      APPFOUNDRY_MCP_WORKER: '0',
      SUPABASE_URL: '',
      SUPABASE_SECRET_KEY: '',
    },
    stderr: 'pipe',
  }));
  const { tools } = await client.listTools();
  assert.ok(tools.some(tool => tool.name === 'appfoundry_start'));
  const handoff = tools.find(tool => tool.name === 'appfoundry_start_from_spec');
  assert.ok(handoff?.inputSchema.required.includes('spec'));
  assert.equal(handoff.inputSchema.required.includes('idea'), false);
  const started = await client.callTool({
    name: 'appfoundry_start',
    arguments: { title: 'MCP test', idea: 'A single screens app', platforms: ['web'] },
  });
  assert.equal(started.isError, undefined, JSON.stringify(started));
  const runId = started.structuredContent.id;
  const status = await client.callTool({ name: 'appfoundry_status', arguments: { runId } });
  assert.equal(status.structuredContent.title, 'MCP test');
  assert.equal(status.structuredContent.status, 'queued');
  assert.equal(status.structuredContent.currentStage, 'discovery');
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const worker = createWorker(store, {
    home,
    async executeStage({ run }) {
      const text = run.conversation.length ? '谁维护这套应用？' : '谁使用这套应用？';
      return { summary: text, questions: [{ id: 'audience', text }] };
    },
  });
  assert.ok(tools.find(tool => tool.name === 'appfoundry_answer').inputSchema.required.includes('expectedRound'));
  await worker.tick();
  const firstRound = await client.callTool({ name: 'appfoundry_status', arguments: { runId } });
  assert.equal(firstRound.structuredContent.expectedRound, 0);
  const reply = (expectedRound, answer) => client.callTool({
    name: 'appfoundry_answer',
    arguments: { runId, expectedRound, answers: [{ id: 'audience', answer }] },
  });
  assert.equal((await reply(undefined, '缺少轮次')).isError, true);
  assert.equal((await reply(firstRound.structuredContent.expectedRound, '学生')).structuredContent.status, 'queued');
  await worker.tick();
  const secondRound = await client.callTool({ name: 'appfoundry_status', arguments: { runId } });
  assert.equal(secondRound.structuredContent.expectedRound, 1);
  const stale = await reply(firstRound.structuredContent.expectedRound, '旧回答');
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /已进入下一轮/);
  assert.deepEqual((await controller.get({ runId })).answers, [{ id: 'audience', answer: '学生' }]);
  const current = await reply(secondRound.structuredContent.expectedRound, '教师');
  assert.deepEqual(current.structuredContent.answers.map(entry => entry.answer), ['学生', '教师']);

  const requestId = '147fd9d0-662c-4a16-a4db-b73443e2ea89';
  const request = { name: 'appfoundry_start_from_spec', arguments: { ...confirmed, requestId } };
  const accepted = await client.callTool(request);
  assert.equal(accepted.isError, undefined, JSON.stringify(accepted));
  assert.equal(accepted.structuredContent.title, confirmed.title);
  assert.equal(accepted.structuredContent.currentStage, 'design');
  assert.equal(accepted.structuredContent.status, 'queued');

  const repeated = await client.callTool(request);
  assert.equal(repeated.structuredContent.id, accepted.structuredContent.id);
  const acceptedStatus = await client.callTool({
    name: 'appfoundry_status', arguments: { runId: accepted.structuredContent.id },
  });
  assert.equal(acceptedStatus.structuredContent.currentStage, 'design');

  const ordinary = {
    title: 'Ordinary HTTP and MCP launch', idea: 'One submitted request', platforms: ['mobile', 'web'],
    requestId: 'f255fa00-605a-4053-ad8e-09801426f97e',
  };
  const [throughHttp, throughMcp] = await Promise.all([
    dispatchControl(controller, { action: 'start', ...ordinary }),
    client.callTool({
      name: 'appfoundry_start',
      arguments: { ...ordinary, requestId: ordinary.requestId.toUpperCase(), platforms: ['web', 'mobile'] },
    }),
  ]);
  assert.equal(throughMcp.structuredContent.id, throughHttp.id);
  assert.equal(Object.hasOwn(throughHttp, 'startRequest'), false);
  await assert.rejects(dispatchControl(controller, { action: 'start', ...ordinary, idea: 'Changed inputs' }), { status: 409 });
  await assert.rejects(dispatchControl(controller, { action: 'start', ...ordinary, requestId }), { status: 409 });
  await assert.rejects(dispatchControl(controller, {
    action: 'start_from_spec', ...confirmed, requestId: ordinary.requestId,
  }), { status: 409 });
  await assert.rejects(dispatchControl(controller, { action: 'start', ...ordinary, requestId: 'invalid' }), { status: 400 });
  assert.equal((await controller.list()).runs.filter(run => run.title === ordinary.title).length, 1);

  const designOnly = await client.callTool({
    name: 'appfoundry_start_from_spec',
    arguments: {
      title: 'Refresh the existing design', mode: 'incremental', platforms: ['web'], repoPath: home,
      spec: {
        productMarkdown: '# Update typography while preserving all existing flows',
        brief: { version: 1, audiences: [], flows: [], changedFlowIds: [] },
      },
    },
  });
  assert.equal(designOnly.isError, undefined, JSON.stringify(designOnly));
  assert.equal(designOnly.structuredContent.currentStage, 'design');

});

test('the HTTP control action dispatches the confirmed specification intact', async () => {
  let received;
  const controller = {
    async startFromSpec(params) {
      received = params;
      return { currentStage: 'design' };
    },
  };
  const result = await dispatchControl(controller, { action: 'start_from_spec', ...confirmed });
  assert.deepEqual(received, confirmed);
  assert.equal(result.currentStage, 'design');
});
