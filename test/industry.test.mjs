import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createController } from '../lib/engine.mjs';
import { createStore } from '../lib/store.mjs';
import { withDraftPreflight } from '../lib/draft-preflight.mjs';
import { searchPlan, searchSpec } from '../examples/industry/search-spec.mjs';
import { galleryPilot } from '../lib/gallery-pilot.mjs';
import { industryCandidates, inspectIndustry, requireIndustry } from '../lib/industry-rules.mjs';
import { inspectRequirements } from '../lib/requirements.mjs';
import { applicationChecks, compareMutation, compareScenarios, scenarioChecks } from '../lib/scenario-checks.mjs';
import { compileScenarios, sealScenarios } from '../lib/scenario-plan.mjs';
import { paths, readJSON } from '../lib/stage-files.mjs';
import { flowExamples, flowJourney, flowLabels, prepareFlowBrief, userFlows } from '../lib/user-flows.mjs';

const run = { id: 'industry', mode: 'new', protocolVersion: 17, platforms: ['web'], market: 'mixed', requirementsPolicy: 2 };

test('six module families isolate both markets, scopes, role bindings and changed features', () => {
  const modules = [
    ['search-filter','共享文件搜索筛选','商品搜索筛选','search-after-revoke','search-variant-intersection','详情链接恢复查询','search-restore-context'],
    ['favorites-history','收藏团队筛选','暂停观看历史','saved-filter-downgrade','history-pause-sync','多个收藏夹','save-two-lists'],
    ['invite-share','团队邀请','共享相册','invite-reissued','album-rejoin-link','分享链接','share-link-restricted'],
    ['booking-calendar','会议室预约','取消预约','room-slot-race','booking-old-cancel','跨时区周期日程','calendar-zone-series'],
    ['maps-location','本地配送','共享位置','delivery-single-origin','location-stop-one','地图导航切换目的地','map-late-route'],
    ['import-export','批量导入客户','导出联系人','import-tenant-retry','export-selected-contacts','CSV 导入导出','csv-roundtrip'],
  ];
  const audiences = [{ id: 'staff', market: 'tob' }, { id: 'customer', market: 'toc' }];
  const flows = audiences.map(({ id }, i) => ({ id, platform: 'web', audienceId: id,
    features: modules.map(item => ({ id: id + '-' + item[0], title: item[i + 1], expected: item[5] })) }));
  const rules = flows.flatMap(flow => flow.features.map(f => ({ feature: f.id, access: { [flow.audienceId]: 'allow' } })));
  const brief = { audiences, flows, version: 2, assurance: { rules }, changedFlowIds: ['customer'] };
  const choices = flowExamples([], [], run, brief);
  const selections = [];
  for (const [module, , , business, consumer, , shared] of modules) {
    for (const [actor, market, id, excluded] of [['staff','tob',business,consumer],['customer','toc',consumer,business]]) {
      const ids = userFlows({ module, market }).map(f => f.id);
      assert(ids.includes(shared) && ids.includes(id) && !ids.includes(excluded), module);
      const feature = actor + '-' + module;
      const selected = [{ feature, id: shared }, { feature, id }];
      selections.push(...selected);
      const offered = choices.filter(f => f.actor === actor && f.features.some(a => a.id === feature));
      assert.deepEqual(offered.map(f => f.id).sort(), [shared, id].sort(), feature);
      assert.throws(() => prepareFlowBrief(brief, run, [{ feature, id: excluded }]), /候选/);
      if (actor === 'staff') assert.throws(() => prepareFlowBrief(brief, { ...run, mode: 'incremental' }, selected), /候选/);
    }
  }
  const { preparedBrief, selectedFlows } = prepareFlowBrief(brief, run, selections);
  assert.equal(selectedFlows.length, selections.length);
  for (const { feature, id, actor } of selectedFlows) {
    const rule = preparedBrief.assurance.rules.find(r => r.feature === feature);
    const journey = rule.journeys.find(j => j.id === id);
    const scenario = { ...journey, journey: id };
    const market = audiences.find(a => a.id === actor).market;
    assert.equal(journey.actor, actor);
    assert.deepEqual(flowLabels([], { actor }, scenario, market), ['flow:' + id]);
    const other = market === 'toc' ? 'tob' : 'toc';
    const shared = modules.some(([, , , , , , common]) => id === common);
    assert.deepEqual(flowLabels([], { actor }, scenario, other), shared ? ['flow:' + id] : []);
  }
  const rechecked = flowExamples([], [], run, preparedBrief);
  assert.equal(rechecked.length, selections.length);
  assert(rechecked.every(f => f.status === 'matched'));
  assert(rules.every(rule => !rule.journeys));
  assert.throws(() => prepareFlowBrief(brief, { ...run, platforms: ['mobile'] },
    [{ feature: 'customer-invite-share', id: 'album-rejoin-link' }]), /候选/);
});

test('selection expands before approval, reuses the same history, freezes one case and refuses stale approvals', async t => {
  const home = await mkdtemp(join(tmpdir(), 'af-flow-spec-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const request = searchSpec();
  const { flowSelections, brief, revision, productMarkdown, ...input } = request;
  const baseline = await controller.assess_requirements({ ...request, flowSelections: undefined });
  assert.equal(baseline.flowExamples[0].status, 'candidate');
  const selected = await controller.assess_requirements({ ...request, flowSelections: [...flowSelections, ...flowSelections] });
  assert.equal(selected.readyForReview, true);
  assert.notEqual(selected.digest, baseline.digest);
  assert.equal(selected.flowExamples[0].status, 'matched');
  assert.equal(selected.selectedFlows.length, 1);
  assert.equal(selected.selectedFlows[0].status, 'added');
  assert(!brief.assurance.rules[0].journeys);
  const repeat = await controller.assess_requirements({ ...request, brief: selected.preparedBrief });
  assert.equal(repeat.digest, selected.digest);
  assert.equal(repeat.selectedFlows[0].status, 'reused');
  const changed = structuredClone(selected.preparedBrief);
  const original = changed.assurance.rules[0].journeys[0];
  original.id = 'existing-history';
  original.facts.extra = true;
  const reuse = await controller.assess_requirements({ ...request, brief: changed });
  assert.equal(reuse.selectedFlows[0].journey, 'existing-history');
  original.facts['same-detail'] = false;
  await assert.rejects(controller.assess_requirements({ ...request, brief: changed }), /结果、写入或事实不同/);
  const start = b => controller.startFromSpec({ ...input, title: '案例检索', spec: {
    revision, productMarkdown, brief: b, approvedDigest: selected.digest,
  } });
  await assert.rejects(start(brief), /approvedDigest/);
  await assert.rejects(start(changed), /approvedDigest/);
  const started = await start(selected.preparedBrief);
  const saved = (await store.read()).runs[started.id];
  const plan = searchPlan(saved, saved.pendingSpec.brief);
  assert.equal(plan.scenarios.length, searchPlan(saved, brief).scenarios.length + 1);
  const [match] = plan.scenarios.filter(s => s.rules?.includes('flow:search-restore-context'));
  assert.equal(match.layer, 'web-e2e');
  assert.deepEqual(plan.flowSteps['search-restore-context'].map(step => step[1]), [...match.input.given, match.input.event]);
  await mkdir(join(home, '.appfoundry'));
  await writeFile(join(home, '.appfoundry/PRODUCT.md'), productMarkdown);
  await writeFile(join(home, '.appfoundry/brief.json'), JSON.stringify(brief));
  await withDraftPreflight(home, saved, undefined, async () => {
    const result = spawnSync(process.execPath, ['.appfoundry/check-draft.mjs','--select-flows','find-case=search-restore-context'],
      { cwd: home, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), selected.preparedBrief);
    assert.deepEqual(await readJSON(home, paths.brief), brief);
    await writeFile(join(home, paths.brief), result.stdout);
    const recheck = spawnSync(process.execPath, ['.appfoundry/check-draft.mjs','--flows'], { cwd: home, encoding: 'utf8' });
    assert.equal(recheck.status, 0, recheck.stderr);
    assert.equal(JSON.parse(recheck.stdout).find(f => f.id === 'search-restore-context').status, 'matched');
  });
});

test('shared histories follow requested capabilities even without an industry rule', async () => {
  const controller = createController();
  const suggest = (idea, market = 'toc') => controller.assess_requirements({ platforms: ['web'], market, idea });
  const result = await suggest('社区post，文件上传和管理，文件预览');
  assert.equal(result.industry, undefined);
  assert.deepEqual(result.flowExamples.map(f => f.id), ['post-retry','upload-retry','deleted-file-links','preview-late-denial']);
  assert(result.flowExamples.every(f => f.market === 'toc' && f.status === 'candidate'));
  assert.equal((await suggest('HTTP POST /api，不做文件上传、文件预览')).flowExamples, undefined);
  const mixed = await suggest('商家定时发布帖子，消费者可以文件预览但不允许下载原件', 'mixed');
  assert.deepEqual(mixed.flowExamples.map(f => [f.market, f.id]), [
    ['tob','post-retry'], ['tob','post-cancel-schedule'], ['toc','preview-late-denial'], ['toc','preview-only'],
  ]);
  assert((await suggest('文件预览遇到不支持的格式允许下载原件')).flowExamples.some(f => f.id === 'preview-fallback'));
  for (const market of ['tob','toc','shared']) {
    const flows = userFlows({ market, module: 'file-upload', app: 'Google Drive', actor: 'member' });
    assert.deepEqual(flows.map(f => f.id), ['upload-resume']);
    assert.deepEqual(flows[0].journey.effects, { file: 'write' });
  }
  assert(!userFlows({ market: 'shared' }).some(f => f.rule));
});

test('collaboration, messaging, reviews and commerce stay inside their product and capability scope', async () => {
  const controller = createController();
  const suggest = async (idea, market = 'toc') => {
    const result = await controller.assess_requirements({ platforms: ['web'], market, idea });
    return (result.flowExamples ?? []).filter(f => f.module);
  };
  // Each scenario has a positive witness. The exact sets also catch unrelated
  // recommendations, e.g. 'offline' in the document must not leak to the canvas.
  const scopes = [
    ['协作文档支持离线编辑、群组权限和评论权限，协作画布支持撤销',
      ['doc-offline-blocks','doc-comment-downgrade','doc-access-union','canvas-split-edits','canvas-local-undo']],
    ['Shared whiteboard with offline edits and same property conflicts',
      ['canvas-split-edits','canvas-atomic-conflict','canvas-delete-late-edit']],
    ['群聊支持静默回复，频道通知支持关闭角色提及',
      ['message-sender-retry','reply-without-ping','notice-channel-override','notice-mention-filter']],
    ['代码评审，支持解决所有讨论、独立批准和多人评审',
      ['review-pending','review-open-thread','review-independent-push','review-draft-conflict']],
    ['购物车按库存部分加购，支持刻字；支持取消订单和部分退款',
      ['cart-stale-line','cart-split-lines','cart-stock-clamp','order-cancel-replay','order-partial-refund']],
    ['购物车超库存时禁止部分加购，取消订单不回补库存', ['cart-stale-line']],
    ['Figma 风格的展示页，不需要协作文档、多人画布、购物车、聊天消息', []],
  ];
  for (const [idea, ids] of scopes) {
    const results = await suggest(idea);
    assert.deepEqual(results.map(f => f.id), ids, idea);
    assert(results.every(f => f.status === 'candidate'));
  }
  const mixed = await suggest('商家提供订单取消和部分退款，买家购物车支持刻字', 'mixed');
  assert.deepEqual(mixed.map(f => [f.market, f.id]), [
    ['tob','order-cancel-replay'], ['tob','order-partial-refund'], ['toc','cart-stale-line'], ['toc','cart-split-lines'],
  ]);
  const reviews = userFlows({ module: 'review', app: 'GitHub', market: 'tob', actor: 'operator' });
  assert.deepEqual(reviews.map(f => f.id), ['review-pending','review-open-thread','review-independent-push']);
  assert.deepEqual(reviews.find(f => f.id === 'review-open-thread').journey.effects, { revision: 'write' });
  assert.equal(userFlows({ app: 'GitHub', id: 'approval-after-edit' }).length, 1);
});

test('module matches isolate audiences and distinguish file revocation, download limits and committed writes', () => {
  const audiences = [{ id: 'editor', market: 'tob' }, { id: 'viewer', market: 'toc' }];
  const flows = audiences.map(a => ({ id: a.id, platform: 'web', audienceId: a.id, features: [
    { id: a.id + '-doc', title: '文件预览，禁止下载' }, { id: a.id + '-data', kind: 'upload', title: '分片上传' },
  ] }));
  const brief = { audiences, flows, changedFlowIds: ['viewer'] };
  const scenario = id => {
    const { id: journey, ...s } = flowJourney(id, 'editor');
    return { journey, ...s };
  };
  const late = scenario('preview-late-denial'), limited = scenario('preview-only'), resume = scenario('upload-resume');
  const rows = [{ id: 'editor-doc', actor: 'editor', scenarios: [late, limited] },
    { id: 'editor-data', actor: 'editor', scenarios: [resume] }];
  const selected = (params = run) => flowExamples([], rows, params, brief).filter(f => f.id !== 'upload-retry');
  assert.deepEqual(selected().map(f => [f.actor, f.status]), [
    ['editor','matched'], ['editor','matched'], ['editor','matched'],
    ['viewer','candidate'], ['viewer','candidate'], ['viewer','candidate'],
  ]);
  assert.deepEqual(flowLabels([], rows[0], late), ['flow:preview-late-denial']);
  assert.deepEqual(flowLabels([], rows[0], limited), ['flow:preview-only']);
  limited.facts['preview-visible'] = false;
  late.facts['stale-content'] = true;
  resume.effects = {};
  assert(selected().filter(f => f.actor === 'editor').every(f => f.status === 'different'));
  assert.deepEqual(flowLabels([], rows[0], limited), []);
  assert.deepEqual(flowLabels([], rows[0], late), []);
  assert.deepEqual(flowLabels([], rows[1], resume), []);
  assert(selected({ ...run, mode: 'incremental' }).every(f => f.actor === 'viewer' && f.status === 'candidate'));
  assert.deepEqual(selected({ ...run, protocolVersion: 16 }), []);
});

test('shared identities cannot borrow coverage across audiences or from unchanged flows', async () => {
  const pilots = ['tob','toc'].map(m => galleryPilot(m).brief);
  const brief = { audiences: pilots.flatMap(p => p.audiences), flows: pilots.flatMap(p => p.flows),
    assurance: { industry: Object.assign({}, ...pilots.map(p => p.assurance.industry)) } };
  const rows = pilots.flatMap(p => inspectRequirements(p, { ...run, market: p.audiences[0].market }).rows);
  const industry = inspectIndustry(brief, run, rows);
  assert.equal(industry.length, 8);
  const cases = rows.map(r => ({ id: r.id, platform: 'web', flowIds: [r.flowId], kind: 'functional',
    featureIds: [r.id], facts: { saved: true } }));
  const requirements = { industry, rows: rows.map(r => ({ ...r, caseIds: [r.id] })) };
  const plan = compileScenarios(run, brief, requirements, { cases });
  const previous = compileScenarios({ ...run, protocolVersion: 16 }, brief, { rows: requirements.rows }, { cases });
  assert.deepEqual(plan.scenarios.map(s => s.id), previous.scenarios.map(s => s.id));
  const tagged = plan.scenarios.flatMap(s => (s.rules ?? []).filter(r => r.startsWith('flow:')));
  assert.deepEqual(tagged.sort(), ['revoked-member-link','checkout-retry','checkout-workspace-switch',
    'refund-late-payment','blocked-media-links','blocked-feed-cursor','current-follow-approval','stale-follow-approval',
    'upload-retry','deleted-file-links','upload-retry','deleted-file-links']
    .map(id => 'flow:' + id).sort());
  assert(!previous.scenarios.some(s => s.rules?.some(r => r.startsWith('flow:'))));
  assert.deepEqual(plan.mutationTargets.map(t => t.rule), ['tob-member-revocation','toc-follow-generation']);
  const chosen = plan.scenarios.find(s => s.id === plan.mutationTargets[1].scenarioId);
  assert.equal(chosen.layer, 'backend');
  assert.equal(chosen.input.generation, 2);
  assert.deepEqual(chosen.input.given, ['reverse-approved','request','withdraw','request']);
  const links = brief.assurance.industry;
  links['tob-otp-replay'].feature = 'person-login';
  assert.throws(() => inspectIndustry(brief, run, rows), /本受众/);
  links['tob-otp-replay'].feature = 'team-login';
  links['toc-private-media'] = { feature: 'person-upload', refs: ['journey:limit:photos'] };
  assert.throws(() => inspectIndustry(brief, run, rows), /多步历史/);
  brief.changedFlowIds = [rows.find(r => r.id === 'team-subscribe').flowId];
  const incremental = industryCandidates({ ...run, mode: 'incremental' }, brief);
  assert(incremental.length && incremental.every(r => r.market === 'tob' && r.features.includes('team-subscribe')));
  const controller = createController();
  const mixed = await controller.assess_requirements({ platforms: ['web'], market: 'mixed',
    idea: '商家采购审批，消费者预约和订票，消费者不需要采购审批' });
  assert.deepEqual(mixed.industry.map(r => r.id), ['tob-approval-version', 'toc-reservation']);
  assert.deepEqual(mixed.flowExamples.map(r => [r.market,r.id,r.status]), [
    ['tob','approval-after-edit','candidate'], ['toc','expired-reservation-retry','candidate'],
  ]);
  const preflight = await controller.assess_requirements({ market: 'toc', platforms: ['web'], idea: '提供最后一个名额的预约，不做下单、自动续费' });
  assert.deepEqual(preflight.industry.map(r => r.id), ['toc-reservation']);
  const input = galleryPilot('toc');
  delete input.brief.assurance.industry;
  const gaps = await controller.assess_requirements(input);
  assert.equal(gaps.readyForReview, false);
  assert.throws(() => requireIndustry(gaps.industry), /toc-private-media/);
  assert(!inspectRequirements(input.brief, { ...run, market: 'toc', protocolVersion: 16 }).industry);
});

test('a reusable flow distinguishes changed effects, missing evidence and the wrong request generation', () => {
  const brief = galleryPilot('toc').brief;
  const report = inspectRequirements(brief, { ...run, market: 'toc' });
  const statuses = () => Object.fromEntries(flowExamples(report.industry, report.rows).map(f => [f.id, f.status]));
  const approval = report.rows.find(r => r.id === 'person-approve');
  const selected = s => s.layer === 'backend' && s.persona === 'author' && s.given?.join('/') === 'reverse-approved/request/withdraw/request';
  const current = approval.scenarios.find(s => selected(s) && s.generation === 2);
  const stale = approval.scenarios.find(s => selected(s) && s.generation === 1);
  assert.equal(statuses()['current-follow-approval'], 'matched');
  current.effects = {};
  assert.equal(statuses()['current-follow-approval'], 'different');
  assert.equal(statuses()['stale-follow-approval'], 'matched');
  approval.scenarios = approval.scenarios.filter(s => s !== stale);
  assert.equal(statuses()['stale-follow-approval'], 'candidate');
  assert.throws(() => flowJourney('current-follow-approval','reader'), /profile/);
  const media = report.rows.find(r => r.id === 'person-read').scenarios.find(s => s.journey === 'revoked');
  delete media.facts.thumbnail;
  assert.equal(statuses()['blocked-media-links'], 'different');
  media.given.reverse();
  assert.equal(statuses()['blocked-media-links'], 'candidate');
  const [copy] = userFlows({ market: 'toc', id: 'blocked-media-links', actor: 'customer' });
  copy.journey.facts.original = true;
  assert.equal(flowJourney(copy.id, 'customer').facts.original, false);
});

test('only a reached change to the chosen business fact counts, with a fresh verifiable report and unchanged source', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-seats-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const put = (name, value) => writeFile(join(cwd, name), value);
  await mkdir(join(cwd, '.appfoundry'));
  await mkdir(join(cwd, 'tests/appfoundry'), { recursive: true });
  const source = `export function claim(members, user, limit) {
    if (limit < 1) throw Error('invalid limit');
    if (members.size < limit) members.add(user);
    return { seats: members.size, active: members.has(user) };
  }`;
  await put('seats.mjs', source);
  await put('tests/appfoundry/backend.mjs', `
    import { claim } from '../../seats.mjs';
    export async function open() {
      const members = new Set();
      return {
        given(action) {
          if (action === 'send-invites') return !members.size;
          if (action === 'claim-last-seat') return claim(members, 'first', 1).active;
        },
        step() {
          const facts = claim(members, 'second', 1);
          return { outcome: facts.active ? 'accept' : 'reject', effects: {}, facts };
        },
        close() { members.clear(); }
      };
    }`);
  const row = { id: 'claim', flowId: 'invite', caseIds: ['seats'], scenarios: [{
    journey: 'occupied', actor: 'recipient', given: ['send-invites','claim-last-seat'], event: 'claim',
    outcome: 'reject', facts: { seats: 1, active: false },
  }] };
  const industry = [{ id: 'tob-seat-limit', feature: 'claim', market: 'tob', status: 'linked', refs: ['journey:occupied:seats'] }];
  const acceptance = { cases: [{ platform: 'web', kind: 'functional', id: 'seats', facts: { seats: 1, active: false }, flowIds: ['invite'],
    steps: ['Accept a competing invitation'], featureIds: ['claim'] }] };
  const scoped = { ...run };
  await sealScenarios(cwd, scoped, { flows: [{ features: [row] }] }, { requirements: { rows: [row], industry }, acceptance });
  const plan = await readJSON(cwd, paths.scenarioPlan);
  // Isolate the selected nontrivial history, just like the standalone gallery examples.
  const [{ scenarioId }] = plan.mutationTargets;
  plan.scenarios = plan.scenarios.filter(s => s.id === scenarioId);
  await put(paths.scenarioPlan, JSON.stringify(plan));
  const execute = check => spawnSync(process.execPath, check.args, { cwd, encoding: 'utf8', timeout: 5000 });
  const [baseline] = await scenarioChecks(cwd, scoped);
  assert.equal(execute(baseline).status, 0);
  assert.deepEqual(compareScenarios(baseline.coverage, await readJSON(cwd, baseline.coverage.path)).passed, [scenarioId]);
  const manifest = { checks: [] };
  const checks = () => applicationChecks(cwd, scoped, manifest);
  await assert.rejects(checks(), /applicationMutations/);
  const binding = { scenarioId, file: 'seats.mjs', fact: 'seats', operator: 'negate' };
  let previous;
  for (const [expression, status, action] of [
    ['members.size < limit','killed'],
    ['members.has(user)','survived'], // outcome changes but the seat count is still correct
    ['members.size < limit','unreached','send-invites'],
    ['limit < 1','invalid'], // crashing the application is no proof
  ]) {
    manifest.applicationMutations = [{ ...binding, expression, action }];
    await put(paths.checks, JSON.stringify(manifest));
    const [spec] = await checks();
    const result = execute(spec);
    assert.equal(result.status, status === 'killed' ? 0 : 1, result.stderr);
    const report = await readJSON(cwd, spec.path);
    assert.equal(compareMutation(spec, report).status, status);
    if (previous) assert.throws(() => compareMutation(spec, previous), /批次/);
    previous = report;
  }
  assert.equal(await readFile(join(cwd, binding.file), 'utf8'), source);
  manifest.applicationMutations = [{ ...binding, expression: 'members', file: 'tests/appfoundry/backend.mjs' }];
  await assert.rejects(checks(), /production/);
  manifest.applicationMutations = [{ ...binding, expression: 'members.size' }];
  await assert.rejects(checks(), /唯一定位/);
});
