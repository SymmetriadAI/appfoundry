import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { deliverySpec } from '../examples/industry/delivery-fees.mjs';
import { searchSpec } from '../examples/industry/search-spec.mjs';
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
      APPFOUNDRY_TOKEN: 'test-console-token',
      APPFOUNDRY_HOME: home,
      APPFOUNDRY_MCP_WORKER: '0',
      SUPABASE_URL: '',
      SUPABASE_SECRET_KEY: '',
    },
    stderr: 'pipe',
  }));
  const call = async (name, input = {}) => client.callTool({ name: 'appfoundry_' + name, arguments: input });
  assert.equal((await call('list')).structuredContent.requiresAuth, true);
  const { tools } = await client.listTools();
  for (const name of ['appfoundry_start', 'appfoundry_start_from_spec']) {
    const { inputSchema } = tools.find(tool => tool.name === name);
    assert.equal(inputSchema.additionalProperties, false);
    assert.equal('workflow' in inputSchema.properties, false);
    assert.equal('directBuild' in inputSchema.properties, false);
    assert.deepEqual(inputSchema.properties.reviewGates.items.enum, ['direction', 'prototype']);
  }
  const handoff = tools.find(tool => tool.name === 'appfoundry_start_from_spec');
  assert.ok(handoff?.inputSchema.required.includes('spec'));
  assert.equal(handoff.inputSchema.required.includes('idea'), false);
  const preflight = await call('assess_requirements', searchSpec());
  assert.equal(preflight.isError, undefined, preflight.content[0].text);
  const { selectedFlows, preparedBrief } = preflight.structuredContent;
  assert.equal(selectedFlows[0].status, 'added');
  assert.equal(preparedBrief.assurance.rules[0].journeys[0].id, 'search-restore-context');
  const http = await dispatchControl(createController(), { action: 'assess_requirements', ...searchSpec() });
  assert.equal(http.digest, preflight.structuredContent.digest);
  assert.deepEqual(http.preparedBrief, preparedBrief);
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
  const modelUpdate = await call('models', { runId, models: { frontend: { model: 'provider/model', effort: 'ultra' } } });
  assert.equal(modelUpdate.structuredContent.models.frontend.model, 'provider/model');
  assert.equal((await call('review_direction', { runId, expectedAttempt: 1, choice: 'B' })).isError, true);
  assert.equal((await call('review_prototype', { runId, expectedAttempt: 1, decision: 'approve' })).isError, true);
  assert.equal((await call('retry', { runId })).isError, true);
  const artifactId = '11111111-2222-4333-8444-555555555555';
  await store.putArtifact(runId, artifactId, Buffer.from('x'.repeat(60500)), 'application/json; charset=utf-8');
  await store.transact(state => { state.runs[runId].artifacts.push({ id: artifactId, path: 'example.json' }); });
  const artifact = (await call('artifact', { runId, artifactId })).structuredContent;
  assert.equal(artifact.truncated, true);
  assert.equal(artifact.totalCharacters, 60500);
  assert.equal(artifact.content.length, 60000);
  const current = await reply(secondRound.structuredContent.expectedRound, '教师');
  assert.deepEqual(current.structuredContent.answers.map(entry => entry.answer), ['学生', '教师']);

  const requestId = '147fd9d0-662c-4a16-a4db-b73443e2ea89';
  const request = { name: 'appfoundry_start_from_spec', arguments: { ...confirmed, requestId, market: 'toc' } };
  const accepted = await client.callTool(request);
  assert.equal(accepted.isError, undefined, JSON.stringify(accepted));
  assert.equal(accepted.structuredContent.title, confirmed.title);
  assert.equal(accepted.structuredContent.modulePlan.market, 'toc');
  assert.equal(accepted.structuredContent.currentStage, 'design');
  assert.equal(accepted.structuredContent.status, 'queued');

  assert.equal((await call('cancel', { runId })).structuredContent.status, 'cancelled');
  const repeated = await client.callTool(request);
  assert.equal(repeated.structuredContent.id, accepted.structuredContent.id);
  const acceptedStatus = await client.callTool({
    name: 'appfoundry_status', arguments: { runId: accepted.structuredContent.id },
  });
  assert.equal(acceptedStatus.structuredContent.currentStage, 'design');
  assert.equal(accepted.structuredContent.workflow, 'relaxed');
  assert.equal((await call('start_from_spec', { ...confirmed, directBuild: 'all' })).isError, true);
  for (const workflow of ['auto', 'standard', 'direct', 'legacy', 'relaxed']) {
    assert.equal((await call('start_from_spec', { ...confirmed, workflow })).isError, true);
  }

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
  const formal = structuredClone(confirmed);
  formal.spec.brief.version = 2;
  formal.spec.brief.flows[0].features = [{
    id: 'read', title: 'Read article', kind: 'view', needs: [1], steps: [1], edges: [1], expected: 'Title shown',
    page: { id: 'article', route: '/articles/:id', states: ['default', 'missing'] },
    decisions: { empty: { source: 'confirmed', value: 'Explain missing article' } },
  }];
  formal.idea = 'Read an article and explain missing articles.';
  formal.spec.brief.assurance = {
    version: 1, links: [
      { source: 'idea-1', targets: ['read.empty'] },
      { source: 'prd-1', targets: ['read'] },
      { source: 'prd-2', targets: ['read'] },
    ], rules: [{ feature: 'read', entity: 'article', access: { reader: 'allow' },
      effects: {}, exceptions: [{ edge: 1, expected: 'Explain missing article' }] }],
  };
  const assess = () => call('assess_requirements', { platforms: ['web'], idea: formal.idea, ...formal.spec });
  const draft = await assess();
  assert.equal(draft.structuredContent.pending, 1);
  assert.equal((await call('start_from_spec', formal)).isError, true);
  formal.spec.brief.flows[0].features[0].decisions.failure = { source: 'default', value: 'Show retry' };
  const checked = await assess();
  assert.equal(checked.structuredContent.pending, 0);
  assert.ok(checked.structuredContent.readyForReview);
  formal.spec.approvedDigest = checked.structuredContent.digest;
  assert.ok(tools.some(tool => tool.name === 'appfoundry_review_requirements'));
  const live = (await call('start_from_spec', formal)).structuredContent;
  assert.equal(live.requirements.rows[0].page.id, 'article');
  assert.equal((await call('status', { runId: live.id })).structuredContent.requirements.rows[0].id, 'read');
  await checkDeliveryPreflight(call);
});

async function checkDeliveryPreflight(call) {
  const controller = createController();
  for (const stage of ['individual', 'partial', 'complete']) {
    const request = deliverySpec(stage);
    const control = await dispatchControl(controller, { action: 'assess_requirements', ...request });
    const reply = await call('assess_requirements', request);
    assert.equal(reply.isError, undefined, reply.content[0].text);
    const review = reply.structuredContent;
    assert.deepEqual(review.questions, control.questions);
    assert.deepEqual(review.decisionTables, control.decisionTables);
    assert.deepEqual(review.preparedBrief, control.preparedBrief);
    assert.equal(review.digest, control.digest);
    assert.equal(review.readyForReview, stage === 'complete');
    if (stage !== 'complete') {
      assert.equal(review.pending, 1);
      assert.equal(review.digest, undefined);
      continue;
    }
    const { idea, platforms, productMarkdown } = request;
    const spec = { brief: review.preparedBrief, approvedDigest: review.digest, productMarkdown };
    const start = { title: 'Delivery estimate', idea, platforms, spec };
    const changed = structuredClone(start);
    changed.spec.productMarkdown = productMarkdown.replace('16 | 1', '16.01 | 1');
    assert.equal((await call('start_from_spec', changed)).isError, true);
    const accepted = await call('start_from_spec', start);
    assert.equal(accepted.isError, undefined, accepted.content[0].text);
    const run = accepted.structuredContent;
    assert.equal(run.currentStage, 'design');
    const status = (await call('status', { runId: run.id })).structuredContent;
    assert.equal(status.specification.digest, review.digest);
    assert.deepEqual(status.requirements.decisionTables, review.decisionTables);
    assert.deepEqual(status.requirements.webCoverage, review.webCoverage);
  }
}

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
