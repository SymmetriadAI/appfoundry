import assert from 'node:assert/strict';
import test from 'node:test';
import { designMarkets, designProfiles } from '../lib/audience-design.mjs';
import { BENCHMARK_CASES } from '../lib/landing-eval.mjs';
import { compileWebTasks, compositionBrief, describeWebTasks } from '../lib/web-task-plan.mjs';
import { photoHandoff } from '../protocol/photo-handoff.example.mjs';

const run = { id: 'preferences', protocolVersion: 34, mode: 'new', platforms: ['web'] };
const planFor = (example, overrides) => compileWebTasks({ ...run, idea: example.idea, ...overrides },
  example.brief, example.productMarkdown);

test('an unchanged personal task uses a different design comparison for a professional without changing behavior', () => {
  const journal = BENCHMARK_CASES['habit-journal-app'];
  const consumer = planFor(journal);
  const professional = planFor(journal, { market: 'tob' });
  assert.equal(consumer.tasks[0].market, 'toc');
  assert.equal(consumer.tasks[0].exploration, 'visual');
  assert.equal(professional.tasks[0].market, 'tob');
  assert.equal(professional.tasks[0].exploration, 'interaction');
  assert.notEqual(consumer.inputs, professional.inputs);
  assert.deepEqual(consumer.tasks[0].roles, professional.tasks[0].roles);
  assert.deepEqual(consumer.contracts, professional.contracts);
  assert.deepEqual(consumer.groups, professional.groups);
  const legacy = planFor(journal, { protocolVersion: 33 });
  assert.ok(!('market' in legacy.tasks[0]) && !('exploration' in legacy.tasks[0]));
  assert.deepEqual(legacy, planFor(journal, { protocolVersion: 33, market: 'tob' }));
  assert.deepEqual(describeWebTasks(professional, 'plan').audiences, { tob: designProfiles.tob });
  assert.equal(planFor(BENCHMARK_CASES['ops-approval-workbench']).tasks[0].exploration, 'interaction');
  assert.equal(planFor(BENCHMARK_CASES['pulse-saas'], { market: 'tob' }).tasks[0].exploration, 'visual');
});

test('a mixed gallery keeps each actor’s priorities and access across design, screens and handoff', () => {
  const gallery = photoHandoff();
  gallery.brief.audiences[0].market = 'toc';
  gallery.brief.audiences[1].market = 'tob';
  const scope = { ...run, market: 'mixed', idea: gallery.idea };
  const plan = planFor(gallery, scope);
  const tags = plan => plan.tasks.map(t => [t.actor, t.market, t.exploration]);
  assert.deepEqual(tags(plan), [['client', 'toc', 'visual'], ['editor', 'tob', 'interaction'], ['client', 'toc', 'visual']]);
  const catalog = { pages: plan.tasks.map(t => ({ id: t.pageIds[0], platform: 'web', route: '/' + t.pageIds[0],
    flowIds: [t.id], surface: 'product', primaryAction: t.goal })) };
  const bound = compileWebTasks(scope, gallery.brief, gallery.productMarkdown, catalog);
  assert.deepEqual(tags(bound), tags(plan));
  const group = bound.groups.find(g => g.taskIds.includes('deliver'));
  const assignment = compositionBrief(bound, group);
  assert.deepEqual(assignment.audiences, { tob: designProfiles.tob });
  assert.equal(assignment.contracts[0].access.client, 'deny');
  assert.equal(assignment.handoffs[0].legs[0].position, 2);
  assert.deepEqual(tags(planFor(gallery, { market: 'tob' })), tags(plan));
  gallery.brief.changedFlowIds = gallery.brief.flows.map(flow => flow.id);
  const delta = planFor(gallery, { mode: 'incremental' });
  assert.ok(delta.tasks.every(t => t.exploration === 'preserve'));
});

test('unresolved actors do not inherit another user’s audience', () => {
  const brief = { audiences: [{ id: 'shopper', market: 'toc', name: 'Guest', needs: [] },
    { id: 'second', name: 'Participant', needs: ['Open an album'] }] };
  assert.deepEqual([...designMarkets(brief, run).values()], ['toc', 'auto']);
  assert.deepEqual([...designMarkets(brief, { ...run, market: 'mixed',
    modulePlan: { audiences: [{ id: 'second', market: 'tob' }] } }).values()], ['toc', 'tob']);
});
