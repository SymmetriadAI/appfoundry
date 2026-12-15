import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { contentDigest } from '../lib/assurance.mjs';
import { materializeBrief } from '../lib/confirmed-spec.mjs';
import { inspectRequirements } from '../lib/requirements.mjs';
import { createController } from '../lib/engine.mjs';
import { createStore } from '../lib/store.mjs';
import { applyPageMarkets, featureModules, planModules } from '../lib/product-modules.mjs';
import { bindingsFor, bundledSources, moduleManifest, moduleTests, sealModules, verifyModules } from '../lib/module-handoff.mjs';
import { preparePlan } from '../test-support/plan-fixture.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import { gallery } from '../protocol/gallery.example.mjs';
import { deliveryCoverage } from '../lib/gallery-metrics.mjs';
import '../lib/kits/v1/auth.check.mjs';
import '../lib/kits/v1/organization.check.mjs';
import '../lib/kits/v1/billing.check.mjs';
import '../lib/kits/v1/storage.check.mjs';
import '../lib/kits/v1/social.check.mjs';

async function isolated(t) {
  const root = await mkdtemp(join(tmpdir(), 'af-products-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.appfoundry'));
  return root;
}
const write = (cwd, name, data) => writeFile(join(cwd, name), typeof data === 'string' ? data : JSON.stringify(data));
const read = async (cwd, name) => JSON.parse(await readFile(join(cwd, name), 'utf8'));
const runFor = input => ({ id: 'gallery', mode: 'new', platforms: input.platforms, market: input.market,
  protocolVersion: 12, modulePlan: planModules(input.brief, input), requirements: { version: 2 } });

test('the same preflight supports a business, a consumer and a mixed gallery with separate checks', async t => {
  const controller = createController(createStore({ home: await isolated(t), url: '', key: '' }));
  for (const [market, waves] of [
    ['tob', [['auth'], ['organization'], ['billing', 'storage']]],
    ['toc', [['auth'], ['storage'], ['social']]],
    ['mixed', [['auth'], ['organization'], ['billing', 'storage'], ['social']]],
  ]) {
    const input = gallery(market);
    const { modulePlan, digest, readyForReview } = await controller.assess_requirements(input);
    assert.equal(readyForReview, true);
    assert.deepEqual(modulePlan.waves, waves);
    assert.equal(modulePlan.market, market);
    const { idea, platforms, productMarkdown, brief } = input;
    const request = { title: '相册', market, idea, platforms,
      spec: { productMarkdown, brief, approvedDigest: digest } };
    await assert.rejects(controller.startFromSpec({ ...request, market: 'auto' }), /approvedDigest/);
    const run = await controller.startFromSpec(request);
    assert.equal(run.workflow, 'relaxed');
    assert.deepEqual(run.modulePlan, modulePlan);
    const expected = market === 'mixed' ? ['tob', 'toc'] : [market];
    assert.deepEqual(modulePlan.modules.find(m => m.id === 'storage').cases.map(c => c.market), expected);
    assert.equal((await controller.list()).runs.find(r => r.id === run.id).resolvedMarket, market);
  }
});

test('requested tags affect start identity and never imply billing or organizational membership', async t => {
  const controller = createController(createStore({ home: await isolated(t), url: '', key: '' }));
  const start = { idea: '产品官网', title: '企业', platforms: ['mobile'], mode: 'incremental',
    repoPath: '/example', requestId: '02c9e55d-04a1-4938-84f1-e9eb441f5419' };
  await assert.rejects(controller.start({ ...start, market: 'enterprise' }), /产品受众/);
  const initial = await controller.start(start);
  assert.equal(initial.id, (await controller.start({ ...start, market: 'auto' })).id);
  await assert.rejects(controller.start({ ...start, market: 'tob' }), e => e.status === 409);
  const { brief } = gallery('toc');
  assert.deepEqual(featureModules({ kind: 'view', title: '展示登录和付费订阅介绍' }), []);
  assert.deepEqual(featureModules({ kind: 'action', title: '登录演示', modules: [] }), []);
  assert.deepEqual(featureModules({ kind: 'action', title: '邮箱验证码登录' }), ['auth']);
  assert.deepEqual(featureModules({ kind: 'upload', title: '提交附件' }), ['storage']);
  assert.deepEqual(featureModules({ kind: 'action', title: '不需要登录' }), []);
  brief.flows.forEach(f => { f.features[0].modules = []; });
  assert.deepEqual(planModules(brief, { ...start, mode: 'new', platforms: ['web'], market: 'tob' }).modules, []);
});

test('invalid tags fail preflight and module decisions cannot be silently defaulted', async () => {
  const controller = createController();
  const input = gallery('tob');
  const sub = input.brief.flows.find(f => f.id === 'flow-team-subscribe').features[0];
  delete sub.decisions.payer;
  sub.decisions.entitlement.source = 'default';
  delete sub.modules;
  const report = await controller.assess_requirements(input);
  assert.equal(report.readyForReview, false);
  assert.deepEqual(report.questions.map(q => q.key), ['payer', 'entitlement']);
  sub.modules = ['billing', 'billing'];
  await assert.rejects(controller.assess_requirements(input), /重复引用/);
  sub.modules = ['untrusted'];
  await assert.rejects(controller.assess_requirements(input), /modules/);
  input.brief.audiences[0].market = 'mixed';
  await assert.rejects(controller.assess_requirements(input), /受众标签/);
});

test('page audiences follow each flow, preserve explicit tags and leave shared or retained screens alone', () => {
  const input = gallery();
  const run = runFor({ ...input, market: 'auto' });
  assert.equal(run.modulePlan.market, 'mixed');
  const pages = [['team-login'], ['person-feed'], ['team-login', 'person-login'], ['person-login'], ['team-invite']]
    .map((ids, i) => ({ id: 'page-' + i, flowIds: ids.map(id => 'flow-' + id) }));
  pages[3].visualReferenceAudience = 'tob';
  applyPageMarkets({ pages, changedPageIds: pages.slice(0, 4).map(p => p.id) }, input.brief, { ...run, mode: 'incremental' });
  assert.deepEqual(pages.map(p => p.visualReferenceAudience), ['tob', 'toc', undefined, 'tob', undefined]);
  const brief = { ...input.brief, changedFlowIds: ['flow-person-feed'] };
  const delta = planModules(brief, { ...run, mode: 'incremental' });
  assert.deepEqual(delta.waves, [['social']]);
  assert.deepEqual(delta.modules[0].cases[0].featureIds, ['person-feed']);
});

test('mobile preflight and an incremental update respect the target platform and inherited audience', async () => {
  const controller = createController();
  const mobile = gallery();
  mobile.platforms = ['mobile'];
  for (const flow of mobile.brief.flows) flow.platform = 'mobile';
  const native = await controller.assess_requirements(mobile);
  assert.equal(native.readyForReview, true);
  assert.equal(native.modulePlan.modules.flatMap(m => m.cases).filter(c => c.platform === 'mobile').length, 7);

  const { brief: baseline } = gallery();
  const run = { market: 'mixed', mode: 'incremental', platforms: ['web'], protocolVersion: 12 };
  const delta = { version: 2, audiences: [], flows: baseline.flows.filter(f => f.id === 'flow-person-upload'),
    changedFlowIds: ['flow-person-upload'] };
  const partial = await controller.assess_requirements({ ...run, brief: delta });
  assert.equal(partial.modulePlan.modules[0].cases[0].market, 'auto');
  const merged = materializeBrief(delta, baseline, run);
  const plan = planModules(merged, run);
  assert.deepEqual(plan.waves, [['storage']]);
  assert.deepEqual(plan.modules[0].cases.map(c => c.id), ['af-storage-toc-web']);
  // The regression inventory keeps all accepted functions. Only module work is scoped to the delta.
  assert.equal(inspectRequirements(merged, run).rows.length, baseline.flows.length);
});

test('module handoff only installs selected bundled files, verifies shipping imports and protects collisions', async t => {
  const cwd = await isolated(t);
  const run = { ...runFor(gallery('tob')) };
  const bindings = run.modulePlan.modules.map(({ id }) => ({ id, source: id === 'billing' ? 'bundled' : 'existing',
    entry: 'service.ts', reason: 'Adapt the existing backend' }));
  const candidates = await bundledSources(run);
  assert.equal(Object.keys(candidates).length, 5);
  assert.match(candidates['appfoundry-kit/v1/storage.mjs'], /'user', 'organization'/);
  assert.equal(candidates['appfoundry-kit/v1/social.mjs'], undefined);
  await assert.rejects(bundledSources({ modulePlan: { modules: [{ id: '../../escape' }] } }), /Unknown module/);
  const plan = { architecture: { moduleBindings: bindings }, acceptance: { cases: [] } };
  await assert.rejects(sealModules(cwd, run, { ...plan, architecture: {} }), /moduleBindings/);
  bindings[0].entry = 'tests/login.ts';
  await assert.rejects(sealModules(cwd, run, plan), /production/);
  bindings[0].entry = 'service.ts';
  const files = await sealModules(cwd, run, plan);
  assert.equal(files.length, 4);
  assert.ok(files.includes('appfoundry-kit/v1/billing.sql'));
  for (const file of ['appfoundry-kit/v1/billing.mjs', 'appfoundry-kit/v1/billing.sql']) {
    assert.equal(await readFile(join(cwd, file), 'utf8'), candidates[file]);
  }
  assert.deepEqual(await sealModules(cwd, run, plan), files);
  assert.equal(plan.acceptance.cases.length, 4);
  assert.deepEqual((await moduleTests(cwd, run)).map(m => m.id), ['kit-billing']);
  await write(cwd, 'service.ts', "import { startSubscription } from './appfoundry-kit/v1/billing.mjs';");
  await assert.rejects(verifyModules(cwd, run, true), /must use/);
  await write(cwd, 'service.ts', "export { startSubscription } from './appfoundry-kit/v1/billing.mjs';");
  assert.deepEqual(await verifyModules(cwd, run, true), files);
  await write(cwd, 'appfoundry-kit/v1/billing.sql', 'select 1');
  await assert.rejects(sealModules(cwd, run, plan), /Refusing to overwrite/);
  assert.equal(await readFile(join(cwd, 'appfoundry-kit/v1/billing.sql'), 'utf8'), 'select 1');
});

test('mixed gallery freezes kits, demands executable negative cases and protects implementation bindings', async t => {
  const cwd = await isolated(t);
  execFileSync('git', ['init', '-q'], { cwd });
  const input = gallery();
  const run = { ...runFor(input) };
  await write(cwd, '.appfoundry/PRODUCT.md', input.productMarkdown);
  await write(cwd, '.appfoundry/brief.json', input.brief);
  run.planDigest = await preparePlan(cwd, run);
  await verifyFreeze(cwd, run);
  const manifest = await read(cwd, moduleManifest);
  assert.equal(manifest.files.length, 11);
  const cases = (await read(cwd, '.appfoundry/acceptance.json')).cases;
  const security = cases.filter(c => c.appfoundryModule);
  assert.equal(security.length, 7);
  assert.match(security.find(c => c.id === 'af-storage-tob-web').steps.join(' '), /another organization/);
  assert.match(security.find(c => c.id === 'af-storage-toc-web').steps.join(' '), /personal account/);
  const helpers = await moduleTests(cwd, run);
  assert.equal(helpers.length, 5);
  // Run the actual delivered source and checks outside AppFoundry's node_modules.
  execFileSync(process.execPath, ['--test', ...helpers.map(h => h.file)], { cwd, env: { PATH: process.env.PATH } });
  await write(cwd, 'service.mjs', manifest.modules.map(m => "export * from './appfoundry-kit/v1/" + m.id + ".mjs';").join('\n'));
  const api = await import(pathToFileURL(join(cwd, 'service.mjs')).href);
  const member = { userId: '42', role: 'reader', organizationId: '42', status: 'active' };
  const post = { authorId: 'author', status: 'published', visibility: 'followers' };
  const relation = { viewerId: '42', authorId: 'author', blockedByAuthor: false, blockedByViewer: false, follow: 'pending' };
  const readTeam = () => api.requireMember(member, { actorId: '42', organizationId: '42', roles: ['reader'] });
  const readPerson = () => api.canViewPost(post, '42', relation);
  assert.equal(readTeam(), member);
  assert.equal(readPerson(), false);
  member.status = 'removed';
  relation.follow = 'approved';
  assert.throws(readTeam, /Membership/);
  assert.equal(readPerson(), true);
  relation.blockedByAuthor = true;
  assert.equal(readPerson(), false);
  await write(cwd, 'package.json', { scripts: { lint: 'eslint .', typecheck: 'tsc', build: 'vite build', e2e: 'playwright test' } });
  await write(cwd, 'package-lock.json', { lockfileVersion: 3 });
  await write(cwd, 'eslint.config.js', 'export default [];');
  const check = { id: 'browser', script: 'e2e', kind: 'web-e2e', cwd: '.', flowIds: input.brief.flows.map(f => f.id),
    testFiles: ['gallery.spec.js'], caseIds: cases.filter(c => !c.appfoundryModule).map(c => c.id),
    visualSnapshots: (await read(cwd, '.appfoundry/pages.json')).pages.flatMap(({ id: pageId }) =>
      ['zh', 'en'].flatMap(locale => ['desktop', 'narrow'].map(viewport => ({ pageId, locale, viewport,
        path: 'test-results/appfoundry/' + pageId + '-' + locale + '-' + viewport + '.png' })))) };
  const checks = { version: 1, install: [{ cwd: '.', manager: 'npm' }], checks: [
    { id: 'lint', script: 'lint', kind: 'lint', cwd: '.', ruleFiles: ['eslint.config.js'] },
    { id: 'build', script: 'build', kind: 'build', cwd: '.' }, { id: 'typecheck', script: 'typecheck', kind: 'typecheck', cwd: '.' }, check,
  ] };
  const save = () => write(cwd, '.appfoundry/checks.json', checks);
  await write(cwd, 'gallery.spec.js', cases.map(c => c.id).join('\n'));
  await save();
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /has no executable test mapping/);
  check.caseIds.push(...security.map(c => c.id));
  check.testFiles = ['.appfoundry/acceptance.json'];
  await save();
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /must appear by ID/);
  check.testFiles = ['gallery.spec.js'];
  await save();
  await verifyFreeze(cwd, run, { checks: true });
  const pageCase = cases.find(c => c.kind === 'functional');
  const backend = { id: 'server', kind: 'backend', script: 'e2e', cwd: '.', testFiles: ['server.test.mjs'], caseIds: [pageCase.id] };
  await write(cwd, 'server.test.mjs', pageCase.id);
  checks.checks.push(backend);
  await save();
  await verifyFreeze(cwd, run, { checks: true });
  check.caseIds.splice(check.caseIds.indexOf(pageCase.id), 1);
  await save();
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /has no executable test mapping/);
  check.caseIds.push(pageCase.id);
  backend.caseIds = [cases.find(c => c.kind === 'ui').id];
  await save();
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /cannot verify acceptance/);
  checks.checks.pop();
  await save();
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('switch', '-q', '-c', 'appfoundry/gallery');
  git('add', '.');
  git('-c', 'user.name=AppFoundry', '-c', 'user.email=test@example.test', 'commit', '-qm', 'gallery');
  const evidence = [...helpers.map(item => ({ ...item, passed: true })), { ...check, passed: true }];
  const review = { passed: true, reviewedCaseIds: [...check.caseIds] };
  const delivery = { ...run, status: 'completed', workspace: cwd, deliveryCommit: git('rev-parse', 'HEAD'),
    verification: { evidence, review } };
  assert.equal((await deliveryCoverage(delivery)).verified, 5);
  evidence[0].passed = false;
  assert.equal((await deliveryCoverage(delivery)).verified, 4);
  review.reviewedCaseIds = review.reviewedCaseIds.filter(id => id !== 'af-storage-toc-web');
  assert.equal((await deliveryCoverage(delivery)).verified, 3);
  evidence.at(-1).passed = false;
  assert.equal((await deliveryCoverage(delivery)).verified, 0);
  await write(cwd, 'service.mjs', 'export const unbound = true;');
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /must use the supplied module/);
  await assert.rejects(deliveryCoverage(delivery), /交付工作树/);
  await write(cwd, 'appfoundry-kit/v1/auth.mjs', 'export {};');
  await assert.rejects(verifyFreeze(cwd, run), /Frozen specification changed/);
});

test('a registered recipient link composes storage policy and market cases without a bundled kit', async t => {
  const input = gallery('mixed', { shareLinks: true });
  const review = await createController().assess_requirements(input);
  assert.equal(review.readyForReview, true);
  const link = review.modulePlan.modules.find(mod => mod.id === 'share-link');
  assert.deepEqual(link.requires, ['auth', 'organization', 'storage']);
  assert.deepEqual(link.cases.map(c => c.market), ['tob', 'toc']);
  assert.deepEqual(featureModules({ kind: 'action', title: '分享公开链接' }), []);
  const { brief, productMarkdown } = input;
  const run = { ...runFor(input), protocolVersion: 17, requirementsPolicy: 2,
    specification: { materialized: contentDigest({ brief, productMarkdown }) } };
  const rows = inspectRequirements(brief, run).rows.filter(row => row.id.endsWith('-link'));
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.ok(row.ruleCoverage.missing.includes('risk-share-link'));
    assert.ok(row.ruleCoverage.missing.includes('risk-link-derivatives'));
  }

  const cwd = await isolated(t);
  await write(cwd, '.appfoundry/PRODUCT.md', productMarkdown);
  await write(cwd, '.appfoundry/brief.json', brief);
  run.planDigest = await preparePlan(cwd, run);
  await verifyFreeze(cwd, run);
  const manifest = await read(cwd, moduleManifest);
  const binding = manifest.bindings.find(b => b.id === link.id);
  assert.equal(binding.source, 'existing');
  assert.ok(!manifest.files.some(path => path.includes(link.id)));
  assert.ok(!Object.keys(await bundledSources(run)).some(path => path.includes(link.id)));
  binding.source = 'bundled';
  assert.throws(() => bindingsFor(run, manifest.bindings), /No bundled kit for module share-link/);

  const plan = await read(cwd, '.appfoundry/scenarios.json');
  assert.ok(!Object.hasOwn(plan.kitMutations, link.id));
  const probes = plan.scenarios.filter(s => s.input.module === link.id);
  for (const { market, id } of link.cases) {
    const events = probes.filter(s => s.caseId === id);
    assert.ok(events.every(s => s.layer === 'backend' && s.input.market === market));
    assert.deepEqual(events.map(s => s.input.event), ['current-recipient', 'revoked-link', 'at-expiry',
      ...(market === 'tob' ? ['removed-member-link', 'foreign-business-account']
        : ['switched-account-link', 'other-personal-account']), 'cross-context']);
    assert.equal(events[0].expect.outcome, 'accept');
    assert.ok(events.slice(1).every(s => s.expect.outcome === 'deny'));
    assert.deepEqual(events[1].expect.facts, { readable: false, 'metadata-visible': false });
  }
});
