import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generationLog } from '../lib/arc-benchmark/generation-log.mjs';
import { catalog } from '../lib/arc-benchmark/catalog.mjs';
import { checkRailInput, inRail, railCoverage, railRequest } from '../lib/arc-benchmark/rail.mjs';
import { assessConfirmedSpec } from '../lib/confirmed-spec.mjs';
import { CURRENT_PROTOCOL_VERSION } from '../lib/catalog.mjs';
import results from '../benchmarks/arc/results.json' with { type: 'json' };
import { loopback, pairCases, summarize } from '../lib/arc-benchmark/runner.mjs';

const step = { Given: 'Input', When: 'Choose date', Then: 'Show day' };
const scenario = { id: 'SCN-REQ-3.1.1-01', name: 'Select a date', steps: [step] };
const node = { id: 'REQ-3.1.1', name: 'Dates', description: {}, children: [], scenarios: [scenario] };
const doc = { id: 'ROOT', children: [node], description: {}, scenarios: [] };
const { cases } = catalog('12306', doc, new Set());

test('ARC rejects duplicate scenario identities, dangling references and missing outcomes', () => {
  assert.throws(() => catalog('12306', { ...node, scenarios: [scenario, scenario] }, new Set()), /Duplicate/);
  for (const change of [{ references: ['\\ref[requirement](REQ-7)'] }, { Then: '' }]) {
    assert.throws(() => catalog('12306', { ...node, scenarios: [{ ...scenario, steps: [{ ...step, ...change }] }] }, new Set()));
  }
  assert.equal(inRail('REQ-30.1'), false);
  assert.equal(inRail('REQ-4.1'), true);
});

test('ARC does not conflate enumerated, retried or unexecuted tests with passes', () => {
  const result = { status: 'passed', duration: 12 };
  const one = { title: 'REQ-3.1.1: Select a date', file: 'REQ-3.1.1.spec.ts', line: 6,
    tests: [{ expectedStatus: 'passed', results: [result] }] };
  const report = { errors: [], suites: [{ specs: [one] }] };
  const rows = pairCases(cases, report);
  assert.equal(rows[0].status, 'passed');
  assert.equal(pairCases(cases, report, true)[0].status, undefined);
  for (const status of ['failed', 'timedOut', 'skipped', 'interrupted']) {
    result.status = status;
    const totals = summarize([...rows, ...pairCases(cases, report)]);
    assert.equal(totals.completeRequirements, 0);
    assert.equal(totals.passed, 1);
    assert.equal(totals.unrun, Number(['skipped', 'interrupted'].includes(status)));
  }
  one.tests[0].results.push(result);
  assert.throws(() => pairCases(cases, report), /attempts/);
  assert.throws(() => pairCases(cases, { errors: [], suites: [] }), /numbers/);
  assert.throws(() => pairCases(cases, { ...report, errors: ['launch failed'] }), /runner failed/);
  one.title = 'REQ-3.1.1: Another behavior';
  assert.throws(() => pairCases(cases, report, true), /Unmatched/);
});

test('ARC projection compares upstream steps and provenance even when all IDs remain', () => {
  const links = [1, 2].map(i => ({ source: 'prd-' + i, targets: ['choose-stations'] }));
  const rules = [{ feature: 'choose-stations', facts: {
    'popular-tab': true, 'abcde-tab': true, 'today-selectable': true, 'search-enabled': true,
  } }];
  const spec = { brief: { assurance: { links, rules } }, productMarkdown: '### ' + scenario.id + ' Select a date\nInput Choose date Show day' };
  const check = () => railCoverage(doc, { spec });
  assert.equal(check().retained, 1);
  links.pop();
  assert.equal(check().problems[0].reason, 'unlinked');
  spec.productMarkdown = spec.productMarkdown.replace('Show day', 'Reject day');
  assert.equal(check().problems[0].reason, 'changed');
  spec.productMarkdown = '';
  assert.equal(check().problems[0].reason, 'missing');
});

test('ARC limits entry URLs to isolated local services', () => {
  assert.equal(loopback('http://127.0.0.1:4356'), 'http://127.0.0.1:4356/');
  for (const url of ['http://example.com:5432', 'https://localhost:8900', 'file:///tmp/app', 'http://localhost:3000/?key=abc',
    'http://me@127.0.0.1:1234/', 'http://localhost:3456@outside.example:3000']) assert.throws(() => loopback(url));
});

test('an interrupted generation keeps measured events without inventing usage or retaining prompts', async t => {
  const home = await mkdtemp(join(tmpdir(), 'af-rail-metrics-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const model = { model: 'test', effort: 'medium' };
  const log = generationLog(home, { id: 'rail', createdAt: new Date().toISOString(), protocolVersion: 20,
    specification: { digest: 'digest' }, models: { prototype: model } });
  const read = async () => (await readFile(join(home, 'metrics.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const events = [];
  const ctx = log.observe({ stage: 'prototype', run: {}, onModelUsage: item => events.push(item) });
  assert.deepEqual((await read()).map(row => row.type), ['start', 'stage']);
  ctx.onModelUsage({ input_tokens: 91, cached_input_tokens: 12, output_tokens: 37, prompt: 'private' });
  ctx.onModelTiming({ pass: 'build', seconds: 1.5, failed: false });
  log.checkpoint({ currentStage: 'prototype', status: 'queued', previewPending: 'review', checkpoint: 'rev' });
  log.observe({ stage: 'prototype', run: { previewPending: 'review' } });
  const rows = await read();
  assert.deepEqual(rows.map(r => r.type), ['start', 'stage', 'usage', 'timing', 'checkpoint', 'stage']);
  assert.deepEqual(rows[0].model, model);
  assert.ok(rows.every(row => Number.isFinite(row.elapsedMs)));
  assert.equal(rows[2].cached_input_tokens, 12);
  assert.equal(rows[2].prompt, undefined);
  assert.equal(events.length, 1);
  assert.equal(rows[3].seconds, 1.5);
  assert.equal(rows[4].checkpoint, 'rev');
  assert.equal(rows[5].phase, 'review');
});

test('rail projection binds each pinned public example to a measurable feature history', () => {
  // Only the published IDs are needed, so this test can run without an upstream checkout.
  const ids = results.cases.map(entry => entry.id);
  const tree = { ...doc, children: ['REQ-3', 'REQ-4'].map(section => ({
    ...node, id: section, description: { text: 'Compare trains' }, scenarios: [],
    children: Array.from({ length: section === 'REQ-3' ? 7 : 2 }, (_, i) => {
      const id = section + '.' + (i + 1);
      return { ...node, id, description: { text: 'Find services' },
        scenarios: ids.filter(key => key.startsWith('SCN-' + id + '.') || key.startsWith('SCN-' + id + '-'))
          .map(key => ({ ...scenario, id: key })) };
    }),
  })) };
  const request = railRequest(tree);
  assert.deepEqual(checkRailInput(tree, request).intact, { total: 27, retained: 27, problems: [] });
  const compile = input => assessConfirmedSpec(input.spec, { ...input, protocolVersion: CURRENT_PROTOCOL_VERSION })
    .report.rows.flatMap(row => row.scenarios);
  const histories = compile(request);
  assert.equal(histories.length, 33);
  assert.ok(histories.every(item => Object.keys(item.facts).length));
  for (const id of ids) {
    const reduced = structuredClone(tree);
    const owner = reduced.children.flatMap(n => n.children).find(n => n.scenarios.some(s => s.id === id));
    owner.scenarios = owner.scenarios.filter(s => s.id !== id);
    const missing = railRequest(reduced);
    assert.notDeepEqual(compile(missing), histories, id);
    // Removing the measurement alone must also be detected, even with intact text and links.
    const spec = structuredClone(request.spec);
    spec.brief.assurance.rules = missing.spec.brief.assurance.rules;
    assert.deepEqual(railCoverage(tree, { spec }).problems, [{ id, reason: 'unmeasured' }]);
  }
  tree.children[0].children[0].scenarios.push({ ...scenario, id: 'SCN-REQ-3.1.1-99' });
  assert.throws(() => railRequest(tree), /Unmapped/);
  assert.throws(() => checkRailInput(tree, request), /inventory/);
});
