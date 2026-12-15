import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { contentDigest } from '../lib/assurance.mjs';
import { preparePlan } from '../test-support/plan-fixture.mjs';
import { catalog } from '../lib/modules/index.mjs';
import { planModules } from '../lib/product-modules.mjs';
import { moduleScenarios } from '../lib/kits/v1/scenarios.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { compareScenarios, readScenarioEvidence, scenarioChecks, summarizeScenarios } from '../lib/scenario-checks.mjs';
import { adapterGuide, compileScenarios, usesScenarios } from '../lib/scenario-plan.mjs';
import { journeyStop, selectScenarios, stepsFor, webJourneyOf } from '../lib/scenario-runner.mjs';
import { paths, readJSON } from '../lib/stage-files.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };

const run = { id: 'coverage', protocolVersion: 15, mode: 'new', platforms: ['web'],
  requirementsPolicy: 2, requirements: { version: 2 } };
async function fixture(t, brief = structuredClone(example), options = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-scenarios-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const path of ['.appfoundry', 'tests/appfoundry']) await mkdir(join(cwd, path), { recursive: true });
  const put = (file, data) => writeFile(join(cwd, file), typeof data === 'string' ? data : JSON.stringify(data));
  const productMarkdown = '# Cancel a run';
  await put(paths.product, productMarkdown);
  await put(paths.brief, brief);
  const scoped = { ...run, ...options, specification: { materialized: contentDigest({ brief, productMarkdown }) } };
  scoped.planDigest = await preparePlan(cwd, scoped);
  await verifyFreeze(cwd, scoped);
  return { cwd, scoped, put, plan: await readJSON(cwd, paths.scenarioPlan) };
}

test('v15 freezes a replayable decision table, shortest witnesses and every approved acceptance case', async t => {
  const { cwd, scoped, put, plan } = await fixture(t);
  const cases = (await readJSON(cwd, '.appfoundry/acceptance.json')).cases;
  assert.equal(plan.scenarios.length, 18 + cases.length);
  assert.equal(new Set(plan.scenarios.map(s => s.id)).size, plan.scenarios.length);
  assert.deepEqual(new Set(plan.scenarios.map(s => s.caseId)), new Set(cases.map(c => c.id)));
  assert(plan.scenarios.every(s => s.layer === 'web-e2e'));
  const after = plan.scenarios.find(s => s.input.from === 'cancelled' && s.input.event === 'confirm');
  assert.deepEqual(stepsFor(plan, after).map(s => s.input.event), ['open','confirm','confirm']);
  assert.deepEqual(after.expect, { from:'cancelled', to:'cancelled', outcome:'reject', effects:{} });
  assert.equal(selectScenarios(plan, 'backend').length, 0);
  assert.equal(selectScenarios(plan, 'web-e2e', 'unrelated').length, 0);
  assert.equal(usesScenarios({ ...scoped, protocolVersion: 14 }), false);
  assert.deepEqual(await scenarioChecks(cwd, { ...scoped, protocolVersion: 14 }), []);
  await assert.rejects(scenarioChecks(cwd, scoped), /web-e2e.mjs/);
  const bytes = await readFile(join(cwd, paths.scenarioPlan), 'utf8');
  await put(paths.scenarioPlan, { ...plan, scenarios: plan.scenarios.slice(1) });
  await assert.rejects(verifyFreeze(cwd, scoped), /scenarios.json/);
  await put(paths.scenarioPlan, bytes);
  await put(paths.scenarioRunner, 'process.exit(0)');
  await assert.rejects(verifyFreeze(cwd, scoped), /scenario-runner/);
});

test('v24 seals the generated journey, its driver and its control resolver before implementation', async t => {
  const brief = structuredClone(example);
  const { page, id } = brief.flows[0].features[0];
  const state = 'confirm-cancel';
  page.entry = { state, role: 'button', name: 'Continue' };
  page.controls = [{ state, key: 'keep', role: 'checkbox', name: 'Keep running' }];
  page.journeys = [{ id: 'keep-running', locale: 'en', steps: [
    { feature: id, control: 'keep', action: 'check' }, { feature: id, action: 'observe' },
  ] }];
  const { scoped, cwd, plan, put } = await fixture(t, brief, { protocolVersion: 24 });
  assert.match(adapterGuide(scoped), /withWebRequest/);
  assert.match(adapterGuide(scoped), /rowWithText/);
  assert.doesNotMatch(adapterGuide({ ...scoped, platforms: ['mobile'] }), /withWebRequest|rowWithText/);
  assert.match(await readFile(join(cwd, paths.webJourneyRunner), 'utf8'), /export function rowWithText/);
  assert.match(await readFile(join(cwd, paths.webJourneyRunner), 'utf8'), /export async function withWebRequest/);
  assert.equal(plan.scenarios.filter(s => s.input.journey).length, 1);
  assert.equal(webJourneyOf({ layer: 'web-e2e', input: { event: 'web-journey', journey: 'business-id' } }), undefined);
  await put('tests/appfoundry/web-e2e.mjs', 'export {}');
  const [check] = await scenarioChecks(cwd, scoped);
  const { token, layer, planHash, rows } = check.coverage;
  const row = rows.find(r => r.journey);
  const result = item => {
    const scenarios = compareScenarios(check.coverage, {
      version: 1, layer, planHash, token, results: item ? [{ id: row.id, ...item }] : [],
    });
    return summarizeScenarios([check], [{ id: check.id, kind: 'scenario', scenarios }])[0].journeys;
  };
  assert.deepEqual(result(), [{ id: 'keep-running', status: 'unrun' }]);
  assert.deepEqual(result({ status: 'failed', step: 2, name: 'untrusted' }), [{ id: 'keep-running', status: 'failed', step: 2 }]);
  assert.deepEqual(result({ status: 'failed', step: 3 }), [{ id: 'keep-running', status: 'failed' }]);
  assert.deepEqual(result({ status: 'passed', trace: row.trace, step: 1 }), [{ id: 'keep-running', status: 'failed' }]);
  assert.deepEqual(result({ status: 'passed', trace: row.trace }), [{ id: 'keep-running', status: 'passed' }]);
  for (const path of [paths.webJourneyRunner, paths.featureProbe, paths.scenarioPlan]) {
    const bytes = await readFile(join(cwd, path));
    await put(path, 'export {}');
    await assert.rejects(verifyFreeze(cwd, scoped), /Frozen specification changed/);
    await writeFile(join(cwd, path), bytes);
  }
  await verifyFreeze(cwd, scoped);
});

test('v28 freezes both independent browser readers and the mutation runner before implementation', async t => {
  const brief = structuredClone(example);
  const { page, id } = brief.flows[0].features[0];
  page.controls = [{ state: 'confirm-cancel', key: 'retain', role: 'checkbox', name: 'Retain files' }];
  brief.assurance.rules[0].webFacts = { retained: { source: 'prd-2', value: true } };
  page.journeys = [{ id: 'retain-files', locale: 'en', steps: [
    { feature: id, control: 'retain', action: 'check' },
    { feature: id, control: 'retain', action: 'assert', read: 'checked', source: 'prd-2', expect: { fact: 'retained' } },
  ] }];
  const { scoped, cwd, plan, put } = await fixture(t, brief, { protocolVersion: 28 });
  const journey = plan.scenarios.find(webJourneyOf).input.journey;
  assert.equal(journey.steps[1].expected, true);
  await put('tests/appfoundry/web-e2e.mjs', 'export {}');
  const [check] = await scenarioChecks(cwd, scoped);
  const { token, layer, planHash, rows } = check.coverage;
  const target = rows.find(row => row.journey);
  const stop = journeyStop(journey, { journeyStep: 2, observation: 'mismatch', message: 'private detail' });
  assert.deepEqual(stop, { step: 2, reason: 'mismatch' });
  assert.deepEqual(journeyStop(journey, { journeyStep: 1, observation: 'mismatch' }), { step: 1 });
  const reviewStop = item => {
    const scenarios = compareScenarios(check.coverage, {
      version: 1, token, layer, planHash, results: [{ id: target.id, status: 'failed', ...item }],
    });
    return summarizeScenarios([check], [{ kind: 'scenario', id: check.id, scenarios }])[0].journeys[0];
  };
  const failed = { id: journey.id, status: 'failed', step: 2 };
  assert.deepEqual(reviewStop(stop), { ...failed, reason: 'mismatch' });
  assert.deepEqual(reviewStop({ step: 2, reason: 'private detail' }), failed);
  assert.deepEqual(reviewStop({ step: 2, reason: 'unexpected-visible' }), failed);
  assert.match(adapterGuide(scoped), /webMutations/);
  assert.doesNotMatch(adapterGuide({ ...scoped, protocolVersion: 27 }), /webMutations/);
  for (const path of [paths.webObservations, paths.webMutationRunner]) {
    const bytes = await readFile(join(cwd, path));
    await put(path, 'export {}');
    await assert.rejects(verifyFreeze(cwd, scoped), /Frozen specification changed/);
    await writeFile(join(cwd, path), bytes);
  }
  await verifyFreeze(cwd, scoped);
});

test('typed histories distinguish the old page after withdrawal from the old page after reapplication', () => {
  const brief = structuredClone(example);
  const rule = brief.assurance.rules[0];
  const journey = { actor: 'operator', id: 'withdrawn', event: 'approve', given: ['request','open-page','withdraw'],
    outcome: 'reject', effects: {}, facts: { pending: 0, visible: false } };
  rule.journeys = [journey, { ...journey, id: 'stale', given: [...journey.given,'request'], facts: { pending: 1, visible: false } }];
  const scenarios = inspectRequirements(brief, run).rows[0].scenarios;
  assert.deepEqual(scenarios.slice(-2).map(s => s.facts.pending), [0,1]);
  rule.journeys.push({ ...journey, id: 'alias' });
  assert.throws(() => inspectRequirements(brief, run), /重复的场景/);
  rule.journeys.pop();
  journey.actor = 'stranger';
  assert.throws(() => inspectRequirements(brief, run), /场景角色/);
  journey.actor = 'operator';
  journey.facts = {};
  assert.throws(() => inspectRequirements(brief, run), /facts/);
});

test('the opt-in follow approval model derives 72 service and 21 clickable scenarios with distinct request generations', () => {
  const brief = structuredClone(example);
  const flow = brief.flows[0], feature = flow.features[0];
  feature.kind = 'action';
  feature.modules = ['social'];
  feature.decisions.duplicates = {source:'confirmed',value:'每个申请只允许一条通知'};
  feature.decisions.failure = {source:'confirmed',value:'刷新申请列表'};
  feature.decisions.relationship = {source:'confirmed',value:'批准才能读取'};
  feature.id = 'approve-follow';
  delete feature.machine;
  brief.assurance.rules = [{feature:feature.id, entity:'follow', profile:'follow-approval',
    access:{operator:'allow'}, effects:{relation:'write'},
    exceptions:[{edge:1,expected:'已撤销'},{edge:2,expected:'已有更新的申请'}]}];
  const acceptance = {cases:[{id:'approve',facts:{approved:true},platform:'web',kind:'functional',flowIds:[flow.id],
    featureIds:[feature.id],steps:['审批关注申请']}]};
  const report = traceRequirements(brief,run,acceptance);
  const plan = compileScenarios(run,brief,report,acceptance);
  const all = selectScenarios(plan,'backend');
  const browser = selectScenarios(plan,'web-e2e').filter(s=>s.input.profile);
  assert.equal(all.length,72);
  assert.equal(browser.length,21);
  assert(browser.every(s=>s.input.persona==='author' && s.input.given.includes('open-queue')));
  assert.equal(all.filter(s=>s.input.persona==='third' && s.expect.outcome==='deny').length,24);
  const opened = browser.filter(s=>s.input.given.slice(0,4).join('/')==='reverse-none/request/open-queue/withdraw');
  assert.deepEqual(opened.map(s=>s.expect.facts.pending),[0,1]);
  assert.equal(browser.filter(s=>s.input.generation===2 && s.expect.facts.readable).length,3);
});

test('standard, mixed and incremental plans partition UI, native, backend and market obligations', () => {
  const brief = structuredClone(example);
  const flow = brief.flows[0], feature = flow.features[0];
  const entry = { id:'action', platform:'web', flowIds:[flow.id], featureIds:[feature.id], kind:'functional', facts:{ saved: true } };
  const acceptance = { cases: [entry] };
  const requirements = traceRequirements(brief, run, acceptance);
  const standard = { ...run };
  const plan = compileScenarios(standard, brief, requirements, acceptance);
  assert.equal(plan.scenarios.length, 19);
  assert.throws(() => compileScenarios(standard, brief, requirements, { cases:[{ ...entry, facts:{} }] }), /facts/);
  const other = { ...entry, id:'other', flowIds:['unchanged'], kind:'ui' };
  const changed = compileScenarios({ ...standard, mode:'incremental' }, { ...brief, changedFlowIds: [flow.id] },
    requirements, { cases:[other,entry] });
  assert.deepEqual(changed.scenarios, plan.scenarios);
  for (const market of ['tob','toc']) {
    const moduleCase = { id: 'af-organization-' + market, market, kind: 'security', platform:'web',
      flowIds:[flow.id], appfoundryModule:'organization' };
    const modulePlan = { market:'mixed', modules:[{ id:'organization', cases:[moduleCase] }] };
    const mixed = compileScenarios({ ...standard, modulePlan }, brief, requirements, { cases:[entry,moduleCase] });
    const bank = selectScenarios(mixed, 'backend');
    assert.deepEqual(bank.map(r => r.input.event), ['cross-organization','removed-member',
      market === 'tob' ? 'foreign-business-account' : 'other-personal-account','cross-context']);
    assert(bank.every(r => r.expect.outcome === 'deny'));
  }
  flow.platform = entry.platform = 'mobile';
  const native = { ...standard, platforms:['mobile'] };
  const compile = () => compileScenarios(native, brief, traceRequirements(brief, native, acceptance), acceptance);
  assert(compile().scenarios.every(s => s.layer === 'native-e2e'));
  delete feature.page;
  delete brief.assurance.rules[0].observable;
  assert(compile().scenarios.every(s => s.layer === 'backend'));
  assert(moduleScenarios('billing', 'tob', 'tob').some(s => s.input.event === 'duplicate-notification'));
});

test('real runner rejects a persisted result regression, stale reports, wrong layers and non-bijective ledgers', async t => {
  const brief = structuredClone(example);
  delete brief.flows[0].features[0].page;
  delete brief.assurance.rules[0].observable;
  const { cwd, scoped, put } = await fixture(t, brief);
  await put('tests/appfoundry/web-e2e.mjs', 'export {}');
  await put('tests/appfoundry/backend.mjs', `
    import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    export async function open({input}) {
      const dir = await mkdtemp(join(tmpdir(),'job-'));
      const db = join(dir,'status');
      await writeFile(db,'running');
      const read = () => readFile(db,'utf8');
      async function change(event) {
        const from = await read();
        const terminal = ['delivered','cancelled'].includes(from);
        const next = terminal ? null : event === 'finish' ? 'delivered' :
          from === 'running' ? (event === 'open' ? 'confirm-cancel' : null) :
          event === 'confirm' ? 'cancelled' : event === 'dismiss' ? 'running' : null;
        if (next) await writeFile(db,next);
        const to = await read();
        return { from,to,outcome:next?'accept':'reject',
          effects:next==='cancelled'?{files:'keep',checkpoints:'keep'}:{} };
      }
      return {
        async step({event}) {
          if (event==='case' || input.edge) {
            await change('open');
            await change(input.edge === 1 ? 'dismiss' : input.edge === 2 ? 'finish' : 'confirm');
            const state = await read();
            if (input.edge) return { outcome: state === (input.edge === 1 ? 'running' : 'delivered') ? 'exception':'reject', effects:{} };
            return {outcome:'accept',effects:{},facts:{result:state==='cancelled'}};
          }
          return change(event);
        },
        close:()=>rm(dir,{recursive:true,force:true}),
      };
    }`);
  const checks = await scenarioChecks(cwd, scoped);
  const spec = checks.find(c => c.coverage.layer === 'backend');
  const runAdapter = check => spawnSync(process.execPath, check.args, {cwd,encoding:'utf8'});
  const result = runAdapter(spec);
  assert.equal(result.status,0,result.stderr);
  const report = await readJSON(cwd, spec.coverage.path);
  const match = data => compareScenarios(spec.coverage,data);
  const verified = match(report);
  assert.equal(verified.passed.length,19);
  const summary = summarizeScenarios(checks,[{...spec,passed:true,scenarios:verified}]);
  assert.equal(summary.find(s=>s.layer==='backend').complete,true);
  assert.equal(summary.find(s=>s.layer==='web-e2e').complete,false);
  const { results } = report;
  for (const key of ['token','layer','planHash']) assert.throws(()=>match({...report,[key]:'wrong'}),/有误/);
  assert.throws(()=>match({...report,results:[...results,results[0]]}),/重复/);
  assert.throws(()=>match({...report,results:[{id:'unknown'}]}),/未知/);
  assert.deepEqual(match({...report,results:results.slice(1)}).missing,[results[0].id]);
  for (const change of [{status:'skipped'},{skipped:true},{status:'timedOut'},{status:'failed'},{trace:results[1].trace}]) {
    assert.deepEqual(match({...report,results:[{...results[0],...change},...results.slice(1)]}).failed,[results[0].id]);
  }
  const adapter = 'tests/appfoundry/backend.mjs';
  const code = await readFile(join(cwd,adapter),'utf8');
  await put(adapter,code.replace("await writeFile(db,next)", "await writeFile(db,next==='cancelled'?'running':next)"));
  const retry = (await scenarioChecks(cwd,scoped)).find(c=>c.kind==='scenario' && c.coverage.layer==='backend');
  assert.notEqual(retry.coverage.token,spec.coverage.token);
  assert.throws(()=>compareScenarios(retry.coverage,report),/有误/);
  assert.equal(runAdapter(retry).status,1);
  const diff = compareScenarios(retry.coverage,await readJSON(cwd,retry.coverage.path));
  assert(diff.failed.includes(results[0].id));
  assert.equal(diff.missing.length,0);
});

test('an interrupted runner preserves a verified prefix without authorizing delivery or leaking observations', async t => {
  const { cwd, scoped, put, plan } = await fixture(t);
  const scenarios = [1, 2, 3, 4].map(n => ({
    id: 'count-' + n, caseId: 'tally', layer: 'backend', input: { event: 'add', amount: n },
    expect: { outcome: 'accept', effects: { count: n } },
  }));
  await put(paths.scenarioPlan, { ...plan, scenarios });
  await put('tests/appfoundry/backend.mjs', `
    export async function open() {
      return {
        step({ amount }) {
          if (amount === 3) process.exit(23);
          return { outcome: 'accept', effects: { count: amount === 2 ? 'private-value' : amount } };
        },
        close() {},
      };
    }`);
  const [spec] = await scenarioChecks(cwd, scoped);
  const { coverage } = spec;
  const result = spawnSync(process.execPath, spec.args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 23, result.stderr);
  const read = () => readScenarioEvidence(cwd, coverage);
  const partial = { passed: ['count-1'], failed: ['count-2'], missing: ['count-3', 'count-4'], partial: true };
  assert.deepEqual(await read(), partial);
  const { path, progressPath, rows } = coverage;
  const journal = await readFile(join(cwd, progressPath), 'utf8');
  assert(!journal.includes('private-value'));
  await put(progressPath, journal + '{"id":"count-3"');
  assert.deepEqual(await read(), partial);
  const [header, first, second] = journal.trimEnd().split('\n');
  for (const records of [
    [header.replace(coverage.token, 'replay'), first], [header, second], [header, first, first],
    [header, first, '{"bad":"private-value"'], [header, first, second, first, first, first],
  ]) {
    await put(progressPath, records.join('\n') + '\n');
    await assert.rejects(read(), error => /场景进度/.test(error.message) && !error.message.includes('private-value'));
  }
  await put(progressPath, journal.replace(rows[0].trace, 'stale'));
  assert.deepEqual((await read()).failed, ['count-1', 'count-2']);
  const all = rows.map(({ id, trace }) => ({ id, trace, status: 'passed' }));
  await put(progressPath, [header, ...all.map(row => JSON.stringify(row))].join('\n') + '\n');
  const recovered = await read();
  assert.equal(recovered.passed.length, rows.length);
  assert.equal(summarizeScenarios([spec], [{ ...spec, passed: true, scenarios: recovered }])[0].complete, false);
  await put(path, '{');
  await assert.rejects(read(), /Invalid JSON/);
  await put(path, { ...JSON.parse(header), results: all });
  assert.deepEqual(await read(), { passed: rows.map(r => r.id), failed: [], missing: [] });
  if (process.platform !== 'win32') {
    await rm(join(cwd, path));
    await rm(join(cwd, progressPath));
    await symlink(join(cwd, paths.scenarioPlan), join(cwd, progressPath));
    await assert.rejects(read(), /symlinks/);
  }
});

test('ToB application probes enforce current membership and reject stale role data', async t => {
  const brief = structuredClone(example);
  const flow = brief.flows[0], feature = flow.features[0];
  feature.modules = ['organization'];
  feature.decisions.membership = { source:'confirmed', value:'仅当前组织在职成员可以操作' };
  const modulePlan = planModules(brief,{...run,market:'tob'});
  const { cwd,scoped,put } = await fixture(t,brief,{modulePlan});
  await put('tests/appfoundry/web-e2e.mjs', 'export {}');
  const adapter = `
    import { requireMember } from '../../appfoundry-kit/v1/organization.mjs';
    export function open() {
      const member = { userId:'alex',organizationId:'team-a',role:'editor',status:'active' };
      return {
        step({event}) {
          const actorId = event === 'foreign-business-account' ? 'pat' : 'alex';
          const organizationId = event === 'cross-organization' ? 'team-b' : 'team-a';
          if (event === 'removed-member') member.status = 'removed';
          const log = [];
          try {
            requireMember(member,{actorId,organizationId,roles:['editor']});
            log.push('action');
          } catch (error) { if (error.message !== 'Membership required') throw error; }
          const key = {'removed-member':'protected-action','cross-organization':'other-tenant-changed',
            'foreign-business-account':'authority-inherited'}[event];
          return {outcome: log.length?'accept':'deny',effects:log.length?{team:'write'}:{},facts:{[key]:!!log.length}};
        },
        close() { member.status = 'closed'; }
      };
    }`;
  async function check(source,expectedExit) {
    await put('tests/appfoundry/backend.mjs',source);
    const spec = (await scenarioChecks(cwd,scoped)).find(c=>c.coverage.layer==='backend');
    const executed = spawnSync(process.execPath,spec.args,{cwd,encoding:'utf8'});
    assert.equal(executed.status,expectedExit,executed.stderr);
    return compareScenarios(spec.coverage,await readJSON(cwd,spec.coverage.path));
  }
  const ok = await check(adapter,0);
  assert.equal(ok.passed.length,3);
  const stale = await check(adapter.replace("member.status = 'removed'", "member.status = 'active'"),1);
  assert.deepEqual(stale.failed,[ok.passed[1]]);
  assert.equal(stale.passed.length,2);
});

test('every bundled module detects its own isolated source mutation and keeps its original bytes', async t => {
  const brief = structuredClone(example);
  const feature = brief.flows[0].features[0];
  feature.modules = catalog.ids.filter(id => catalog.byId[id].kit);
  for (const id of feature.modules) {
    for (const key of Object.keys(catalog.byId[id].decisions)) {
      feature.decisions[key] ??= { source: 'confirmed', value: 'Only the current owner may change their account.' };
    }
  }
  const protocolVersion = 23;
  const modulePlan = planModules(brief, { ...run, protocolVersion });
  const { cwd, plan } = await fixture(t, brief, { modulePlan, protocolVersion });
  assert.deepEqual(Object.keys(plan.kitMutations), feature.modules);
  for (const id of feature.modules) {
    const source = join(cwd,'appfoundry-kit/v1',id+'.mjs');
    const before = await readFile(source);
    const executed = spawnSync(process.execPath,[paths.scenarioRunner,'mutate',id],{cwd,encoding:'utf8'});
    assert.equal(executed.status,0,executed.stderr);
    assert.match(executed.stdout,/Detected/);
    assert.deepEqual(await readFile(source),before);
  }
});
