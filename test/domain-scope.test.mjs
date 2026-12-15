import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { checkEntry, observeFeature } from '../lib/feature-probe.mjs';
import { inventory, scopeRound, checkScopeLinks } from '../lib/domain-scope.mjs';
import { createController } from '../lib/engine.mjs';
import { dispatchControl } from '../lib/control.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { assessConfirmedSpec } from '../lib/confirmed-spec.mjs';
import { sourceLedger } from '../lib/assurance.mjs';
import { executeStage } from '../lib/stages.mjs';
import { nextDecisionRound } from '../lib/requirement-discovery.mjs';
import { fixture } from '../test-support/discovery-fixture.mjs';

const web = { protocolVersion: 14, requirementsPolicy: 2, platforms: ['web'], mode: 'new', idea: 'A flight booking app' };
const entry = { role: 'link', name: 'Join', state: 'ready', within: { role: 'navigation', name: 'Menu' } };

function shop() {
  const idea = 'An online store with account creation. Exclude all other shopping and profile tools in the initial account prototype.';
  const run = { ...web, idea };
  const items = Object.fromEntries(inventory(run).topics.map(t => [t.id, { status: 'excluded',
    reason: 'Only the sign-up journey is being validated', evidence: idea.split('. ')[1] }]));
  items.identity = { status: 'included', feature: 'join' };
  const f = { id: 'join', title: 'Open enrollment', expected: 'The new account form appears', kind: 'action',
    needs: [1], steps: [1], edges: [1], page: { id: 'home', route: '/', states: ['ready'], entry: structuredClone(entry) },
    decisions: { duplicates: { source: 'default', value: 'Keep a single form open' }, failure: { source: 'default', value: 'Retry in place' } } };
  const brief = { version: 2, scope: { profile: 'store', items },
    audiences: [{ id: 'guest', name: 'Guest', needs: ['Start enrollment'] }],
    flows: [{ id: 'start', platform: 'web', audienceId: 'guest', trigger: 'Enter', steps: ['Click Join'],
      success: 'See form', edgeCases: ['Retry if unavailable'], features: [f] }],
    assurance: { version: 1, links: [{ source: 'idea-1', targets: ['join'] },
      { source: 'idea-2', excluded: 'Other store journeys are deferred' }, { source: 'prd-1', targets: ['join'] }],
    rules: [{ feature: 'join', entity: 'form', access: { guest: 'allow' }, effects: {},
      exceptions: [{ edge: 1, expected: 'Retry the form request' }] }] } };
  return { run, brief, f, items, input: { ...run, brief, productMarkdown: 'Click Join to open the new account form.' } };
}

test('v14 asks domain questions in stable rounds before authoring, pending answers do not close scope', async () => {
  const run = { ...web, conversation: [] };
  const asked = new Set();
  assert.equal(inventory({ ...run, idea: '一个用来预订机票的应用' }).profile, 'air');
  for (const idea of ['Aviation weather monitor', 'Book a hotel', '日历本', '轨道交通查询工具', '不做机票预订', 'No online store']) {
    assert.equal(scopeRound({ ...run, idea }), undefined);
  }
  for (const patch of [{ protocolVersion: 13 }, { mode: 'incremental' }]) assert.equal(scopeRound({ ...run, ...patch }), undefined);
  for (let i = 0; i < 6 && scopeRound(run); i++) {
    const { questions, artifacts } = await executeStage({ run, stage: 'discovery' });
    assert(questions.length <= 4);
    assert.deepEqual(artifacts, []);
    if (i === 1) assert.equal(questions[0].id, 'scope-air-identity');
    run.conversation.push({ questions, answers: questions.map(({ id }, index) => {
      asked.add(id);
      return { id, answer: !i && !index ? 'pending' : 'Include in this release' };
    }) });
  }
  assert.equal(asked.size, 13);
  assert.equal(scopeRound(run), undefined);
});

test('independent omissions survive a simultaneous product question until re-review',
  { skip: process.platform === 'win32' }, async t => {
    const { controller, worker } = await fixture(t);
    const { id: runId } = await controller.start({ title: '复核补问', idea: '介绍页提供本地启动和可复制命令，复核补问',
      platforms: ['web'] });
    const tick = async () => {
      await worker.tick();
      const current = await controller.get({ runId });
      assert.notEqual(current.status, 'failed', current.error);
      return current;
    };
    const first = await tick();
    await controller.answer({ runId, answers: [{ id: first.questions[0].id, answer: '选中文本以便手动复制' }] });
    const second = await tick();
    assert.deepEqual(second.requirements.omissions, ['补全手动复制']);
    assert.equal(second.requirementsReview, undefined);
    await controller.answer({ runId, answers: [{ id: 'duplicate-copy', answer: '重复复制后显示已复制。' }] });
    const proposal = await tick();
    assert.ok(proposal.requirementsReview.digest);
    assert.equal(proposal.requirements.omissions, undefined);
  });

test('idea-only preflight is read-only and explicit topics and challenges are bound to approval', async () => {
  const controller = createController();
  const assess = input => dispatchControl(controller, { action: 'assess_requirements', platforms: ['web'], ...input });
  const first = await assess({ idea: web.idea });
  assert.equal(first.matched, true);
  assert.equal(first.readyForReview, false);
  assert.equal(first.questions.length, 13);
  assert.equal((await assess({ idea: '开源图书馆' })).matched, false);
  const { input, brief } = shop();
  const topic = { id: 'enrollment', label: 'New members', challenge: 'Retry after losing connection' };
  const request = { ...input, scopeTopics: [topic] };
  brief.scope = { profile: 'custom', items: { enrollment: brief.scope.items.identity } };
  const review = await assess(request);
  assert(review.readyForReview);
  assert.equal(review.reviewCases[0].challenge, topic.challenge);
  assert.notEqual((await assess({ ...request, scopeTopics: [{ ...topic, challenge: 'Attempt a duplicate' }] })).digest, review.digest);
  await assert.rejects(assess({ ...request, scopeTopics: undefined }), /scopeTopics/);
  await assert.rejects(assess({ ...request, scopeTopics: [topic, topic] }), /不同编号/);
  await assert.rejects(assess({ ...request, mode: 'incremental' }), /新项目/);
});

test('omitted topics cannot disappear at review, and the normalized import preserves the approved scope and entry', async () => {
  const { run, brief, input, items, f } = shop();
  const assess = request => createController().assess_requirements(request);
  const full = await assess(input);
  assert(full.readyForReview);
  assert.equal(full.scope.items.length, 9);
  assert.equal(full.entryCases.length, 1);
  assert.equal(full.reviewCases[0].feature, f.id);
  const { accepted, review } = assessConfirmedSpec(input, run);
  assert.deepEqual(accepted.brief.scope, brief.scope);
  assert.equal(review.digest, full.digest);
  f.page.entry.name = 'Sign up';
  assert.notEqual((await assess(input)).digest, full.digest);
  delete items.shipping;
  const open = await assess(input);
  assert.deepEqual(open.questions.map(q => q.id), ['scope-store-shipping']);
  assert.equal(open.readyForReview, false);
  assert.throws(() => assessConfirmedSpec(input, run), /delivery/);
  delete brief.scope;
  assert.equal((await assess(input)).questions.length, 9);
});

test('reject wrong scope, invented decisions, invalid evidence and marker-only coverage', () => {
  for (const [change, message] of [
    [({ brief }) => { brief.scope.profile = 'air'; }, /产品领域/],
    [({ items }) => { items.unknown = { status: 'open' }; }, /未知范围项/],
    [({ items }) => { items.cart.evidence = 'Exclude all shopping'; }, /排除依据/],
    [({ items }) => { items.cart.evidence = 'account creation'; }, /排除依据/],
    [({ items }) => { items.cart.reason = 'TBD'; }, /items/],
    [({ items }) => { items.cart = items.identity; }, /独立的主功能/],
    [({ items }) => { items.identity.feature = 'nonexistent'; }, /不存在/],
    [({ f }) => { delete f.page.entry; }, /页面入口/],
    [({ f }) => { f.page.entry.state = 'other'; }, /页面状态/],
    [({ f }) => { f.page.entry.role = 'generic'; }, /entry.role/],
    [({ run }) => { run.conversation = [{ answers: [{ id: 'scope-store-identity', answer: 'Exclude sign-up' }] }]; }, /回答冲突/],
  ]) {
    const fixture = shop();
    change(fixture);
    assert.throws(() => inspectRequirements(fixture.brief, fixture.run), message);
  }
});

test('the latest matching answer must substantiate the selected feature, and independent cases track the parent', () => {
  const { run, brief } = shop();
  const acceptance = { cases: [{ id: 'sign-up', kind: 'functional', platform: 'web', flowIds: ['start'], featureIds: ['join'] }] };
  const report = traceRequirements(brief, run, acceptance);
  assert.deepEqual(report.reviewCases[0].parentCases, ['sign-up']);
  const source = sourceLedger({ ...run, conversation: ['pending', 'Include sign-up'].map(answer =>
    ({ answers: [{ id: 'scope-store-identity', answer }] })) });
  const links = new Map([['r1-a1-1', { targets: ['join'] }]]);
  assert.throws(() => checkScopeLinks(report.scope, source, links), /最新回答/);
  links.set('r2-a1-1', { targets: ['join.failure'] });
  checkScopeLinks(report.scope, source, links);
  acceptance.cases[0].id = report.reviewCases[0].id;
  assert.throws(() => traceRequirements(brief, run, acceptance), /编号/);
});

test('shared controls are bounded per state and never substitute for a primary entry', () => {
  const { run, brief, f } = shop();
  f.page.states.push('expanded');
  f.page.controls = f.page.states.flatMap(state =>
    Array.from({ length: 16 }, (_, i) => ({ state, name: 'Link ' + i, role: 'link' })));
  const other = structuredClone(f);
  other.id = 'manage';
  other.page.entry = f.page.controls[0];
  delete other.page.controls;
  brief.flows[0].features.push(other);
  delete brief.assurance;
  const report = () => inspectRequirements(brief, run);
  assert.equal(report().entryCases.length, 34);
  other.page.entry = entry;
  assert.throws(report, /入口重复/);
  other.page.entry = f.page.controls[0];
  f.page.controls.push({ state: 'ready', role: 'button', name: 'Another action' });
  assert.throws(report, /最多 16/);
  f.page.controls.shift();
  f.page.controls[0] = entry;
  assert.throws(report, /入口重复/);
});

test('batching keeps the original draft intact and asks only unanswered decision IDs', () => {
  const { run, brief, f } = shop();
  for (let i = 0; i < 7; i++) f.decisions['choice-' + i] = { source: 'open', value: 'What about case ' + i + '?' };
  const before = structuredClone(brief);
  const report = inspectRequirements(brief, run);
  const answers = report.questions.map(({ id }) => ({ id, answer: 'Allow' }));
  run.conversation = [{ answers: answers.slice(0, 4) }];
  run.requirementsDraft = brief;
  run.requirements = report;
  const next = nextDecisionRound(run);
  assert.deepEqual(next.questions.map(q => q.id), answers.slice(4).map(a => a.id));
  assert.deepEqual(next.requirementsDraft, before);
  run.conversation.push({ answers: answers.slice(4) });
  assert.equal(nextDecisionRound(run), undefined);
  assert.deepEqual(brief, before);
});

test('the frozen control check rejects an incorrect accessible name, role, landmark, duplicate, disabled or unrelated marker',
  { skip: chromiumUnavailable, timeout: 20000 }, async t => {
    const { run, brief, f } = shop();
    f.page.controls = [{ ...entry, name: 'Contact' }];
    const { rows, entryCases } = traceRequirements(brief, run, { cases: [
      { id: 'signup', kind: 'functional', platform: 'web', flowIds: ['start'], featureIds: ['join'] }] });
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const url = 'http://127.0.0.1:12345/';
    await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await page.goto(url);
    const marker = 'data-af-page="home" data-af-feature="join" data-af-state="ready"';
    const record = () => observeFeature(rows, 'signup', page.locator('[data-af-feature]'), entryCases);
    const link = '<a href="/register" ' + marker + '>Join</a>';
    const menu = inside => '<nav aria-label="Menu">' + inside + '<a href="/contact">Contact</a></nav>';
    await page.setContent(menu(link).replace('Contact', 'Support'));
    await assert.rejects(record(), /control-join-1/);
    await page.setContent(menu(link));
    assert.deepEqual((await record()).entryIds, ['entry-join', 'control-join-1']);
    await assert.rejects(checkEntry(page, { ...entryCases[0], route: '/other' }), /route/);
    for (const body of [menu(link.replace('Join', 'Enroll')), menu('<button ' + marker + '>Join</button>'),
      menu('') + link, menu(link + '<a href="/">Join</a>'), menu(link.replace('href=', 'aria-disabled="true" href=')),
      menu('<a href="/register">Join</a><span ' + marker + '>Join</span>')]) {
      await page.setContent(body);
      await assert.rejects(record(), /entry-join/);
    }
  });
