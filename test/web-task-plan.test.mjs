import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { galleryPilot } from '../lib/gallery-pilot.mjs';
import { traceRequirements } from '../lib/requirements.mjs';
import { compileScenarios } from '../lib/scenario-plan.mjs';
import { exercise } from '../lib/scenario-runner.mjs';
import { paths } from '../lib/stage-files.mjs';
import { executeTasks } from '../lib/task-graph.mjs';
import { compileWebTasks, webTaskPlan } from '../lib/web-task-plan.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

const run = { id: 'review', protocolVersion: 33, platforms: ['web'], mode: 'new', market: 'mixed' };
const feature = id => ({
  id, title: id, kind: 'action', expected: 'Preserve object identity', needs: [1], steps: [1], edges: [1],
  decisions: { duplicates: { source: 'confirmed', value: 'Once per photo' }, failure: { source: 'confirmed', value: 'Keep the draft' } },
  page: { id, route: '/' + id, states: ['ready'], entry: { role: 'button', state: 'ready', name: id } },
});
function photography() {
  const features = ['album', 'detail', 'compare', 'approval'].map(feature);
  const field = { name: 'Photo', role: 'status', read: 'text' };
  features[0].page.entry.transfer = { feature: 'detail', state: 'ready', carry: [{ key: 'photo', from: field, to: field }] };
  features[0].page.journeys = [{ id: 'pick', locale: 'en', steps: [
    { feature: 'album', action: 'click' }, { feature: 'detail', action: 'observe' },
  ] }];
  features[2].page.id = 'detail';
  features[2].page.route = '/detail';
  return { version: 2, audiences: [{ id: 'client', name: 'Client', needs: ['Compare images'] },
    { id: 'staff', name: 'Retoucher', needs: ['Approve edits'] }],
  flows: features.map((f, index) => ({
    id: f.id, platform: 'web', audienceId: index === 3 ? 'staff' : 'client', trigger: 'Open ' + f.title,
    steps: ['Select ' + f.title], success: 'Photo selected', edgeCases: ['Selection unavailable'], features: [f],
  })) };
}

test('one author owns a continuous draft and each shared page, with keyed handoff and stale input rejection', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-web-task-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const brief = photography();
  const put = (name, data) => writeFile(join(cwd, name), JSON.stringify(data));
  await put(paths.brief, brief);
  await put(paths.product, 'Studio');
  const plan = await webTaskPlan(cwd, run, { write: true });
  assert.deepEqual(plan.groups.map(group => group.pageIds), [['album', 'detail'], ['approval']]);
  assert.deepEqual(plan.groups[0].taskIds, ['album', 'detail', 'compare']);
  assert.deepEqual(plan.transfers[0].fields, ['photo']);
  assert.equal(plan.journeys[0].steps[1].target.pageId, 'detail');
  await webTaskPlan(cwd, run);
  await assert.rejects(webTaskPlan(cwd, { ...run, id: 'other' }), /Stale/);
  const catalog = { pages: plan.groups.flatMap(group => group.pageIds.map(id => ({
    id, route: '/' + id, platform: 'web', surface: 'product', flowIds: id === 'detail' ? ['detail', 'compare'] : [id],
  }))) };
  await webTaskPlan(cwd, run, { catalog, write: true });
  catalog.pages[0].route = '/altered';
  await assert.rejects(webTaskPlan(cwd, run, { catalog }), /Stale/);
  await put(paths.product, 'Revised scope');
  await assert.rejects(webTaskPlan(cwd, run), /Stale/);
});

test('mixed gallery preserves separate readers, service rights, source links and denial even with a single page state', () => {
  const { brief, productMarkdown } = galleryPilot('mixed');
  const feature = brief.flows.flatMap(flow => flow.features).find(f => f.id === 'team-read');
  feature.page.states = ['default'];
  const plan = compileWebTasks(run, brief, productMarkdown);
  assert.deepEqual(plan.tasks.find(t => t.id === 'flow-team-login').roles, ['operate']);
  assert.deepEqual(plan.tasks.find(t => t.id === 'flow-team-upload').roles, ['explore', 'operate']);
  const resource = plan.resources.find(r => r.id === 'photo');
  assert.deepEqual(resource.writers, ['team-upload', 'person-upload']);
  assert.ok(resource.consumers.includes('flow-person-feed'));
  const read = plan.contracts.find(c => c.id === 'team-read');
  assert.equal(read.access.person, 'deny');
  assert.ok(read.sources.length > 0);
  assert.ok(read.risks.some(item => item.feedback === 'denied'));
  const cases = brief.flows.map(flow => ({ id: flow.id, platform: 'web', kind: 'functional', flowIds: [flow.id],
    featureIds: flow.features.map(f => f.id), facts: { checked: true } }));
  const requirements = traceRequirements(brief, run, { cases });
  const scenarios = compileScenarios(run, brief, requirements, { cases }).scenarios;
  const denied = scenarios.find(s => s.featureId === 'team-read' && s.input.edge === 2);
  assert.deepEqual(denied.view, { feature: 'team-read', feedback: 'denied' });
  assert.equal(scenarios.filter(s => s.layer === 'backend' && s.view).length, 0);
});

test('excluded and superseded source clauses never become task obligations', () => {
  const { brief, productMarkdown } = galleryPilot('mixed');
  const before = compileWebTasks(run, brief, productMarkdown);
  brief.assurance.links.push(
    { source: 'idea-999', excluded: 'This revision omits printing' },
    { source: 'idea-998', supersededBy: 'idea-1' });
  const after = compileWebTasks(run, brief, productMarkdown);
  assert.deepEqual(after.contracts, before.contracts);
  assert.notEqual(after.inputs, before.inputs);
});

test('an unrelated visible control or the wrong state cannot satisfy a frozen business observation',
  { skip: chromiumUnavailable }, async t => {
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('https://app.invalid/', route => route.fulfill({ contentType: 'text/html', body:
      '<main data-af-page="gallery"><h1>Album</h1><section data-af-feature="read" data-af-state="error">' +
      '<p data-af-feedback="denied">Access denied</p></section></main>' }));
    await page.goto('https://app.invalid/');
    const scenario = { id: 'read', layer: 'web-e2e', input: { event: 'invoke' }, expect: { outcome: 'deny', effects: {} },
      view: { feature: 'read', state: 'error', page: 'gallery', feedback: 'denied' } };
    const check = selector => exercise({ async open(context) {
      assert.equal(context.view, undefined);
      return { async step() { return { locator: page.locator(selector), outcome: 'deny', effects: {} }; }, async close() {} };
    } }, {}, scenario);
    await check('p');
    await assert.rejects(check('h1'), /approved state/);
    await page.locator('section').evaluate(node => { node.dataset.afState = 'ready'; });
    await assert.rejects(check('p'), /approved state/);
    await page.locator('section').evaluate(node => { node.dataset.afState = 'error'; });
    await page.locator('p').evaluate(node => { node.dataset.afFeedback = 'empty'; });
    await assert.rejects(check('p'), /approved state/);
  });

test('task revisions reuse unrelated evidence and recompute only transitive consumers', async () => {
  const graph = [{ id: 'gallery', requires: [], input: 'photo A' }, { id: 'site', requires: [], input: 'Brand' },
    { id: 'verify', requires: ['gallery', 'site'] }];
  const calls = [];
  const build = options => executeTasks(graph, (node, inputs) => {
    calls.push(node.id);
    return node.input ?? Object.values(inputs).join(' ');
  }, options);
  const first = await build();
  assert.equal(first[2].value, 'photo A Brand');
  calls.length = 0;
  graph[0].input = 'photo B';
  const second = await build({ previous: first });
  assert.deepEqual(calls, ['gallery', 'verify']);
  assert.equal(second[2].value, 'photo B Brand');
  assert.notEqual(first[2].digest, second[2].digest);
  calls.length = 0;
  await build({ previous: second, invalidate: ['site'] });
  assert.deepEqual(calls, ['site', 'verify']);
  calls.length = 0;
  second[1].value = 'forged';
  assert.equal((await build({ previous: second }))[1].value, 'Brand');
  assert.deepEqual(calls, ['site']);
  await assert.rejects(build({ current: () => first }), /inputs changed/);
  await assert.rejects(build({ invalidate: ['unknown'] }), /unknown task/);
  await assert.rejects(executeTasks([{ id: 'cycle', requires: ['cycle'] }], () => 0), /cycle/);
});

test('a failed author cancels and drains siblings without releasing dependent work', async () => {
  const graph = [{ id: 'one', requires: [] }, { id: 'two', requires: [] }, { id: 'both', requires: ['one', 'two'] }];
  const calls = [];
  await assert.rejects(executeTasks(graph, async ({ id }, deps, signal) => {
    calls.push(id);
    if (id === 'one') throw new Error('Rejected author');
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    calls.push('drained');
    return true;
  }), /Rejected author/);
  assert.deepEqual(calls, ['one', 'two', 'drained']);
});
