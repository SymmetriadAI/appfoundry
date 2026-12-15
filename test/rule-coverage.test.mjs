import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { contentDigest } from '../lib/assurance.mjs';
import { preparePlan } from '../test-support/plan-fixture.mjs';
import { createController } from '../lib/engine.mjs';
import { galleryPilot } from '../lib/gallery-pilot.mjs';
import { planModules } from '../lib/product-modules.mjs';
import { inspectRequirements, requirementSummary } from '../lib/requirements.mjs';
import { requireRuleCoverage } from '../lib/rule-coverage.mjs';
import { scenarioChecks, summarizeScenarios } from '../lib/scenario-checks.mjs';
import { adapterGuide } from '../lib/scenario-plan.mjs';
import { driverFor } from '../lib/scenario-runner.mjs';
import { paths, readJSON } from '../lib/stage-files.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };

const run = { id: 'approval', protocolVersion: 16, platforms: ['web'], mode: 'new',
  requirementsPolicy: 2, requirements: { version: 2 } };
const get = (brief, id) => brief.assurance.rules.find(rule => rule.feature === id);

test('both audiences preflight all business decisions, exception facts and cross-module risks', async () => {
  for (const market of ['tob','toc']) {
    const response = await createController().assess_requirements(galleryPilot(market));
    assert(response.readyForReview);
    assert.deepEqual(response.ruleCoverage, { linked: market === 'tob' ? 63 : 64, missing: 0, excluded: 0 });
    const risk = market === 'tob' ? 'risk-team-billing' : 'risk-private-media';
    assert.deepEqual(response.modulePlan.modules.flatMap(m => m.profiles ?? []), market === 'toc' ? ['follow-approval'] : []);
    assert(response.rows.some(row => row.ruleCoverage.linked[risk]?.some(ref => ref.startsWith('journey:'))));
    for (const row of response.rows) {
      for (const key of Object.keys(row.decisions)) assert(row.ruleCoverage.linked['decision:' + key]?.length);
    }
  }
});

test('revocation and file derivatives use one browser journey and both require evidence', async t => {
  for (const market of ['tob', 'toc']) {
    const input = galleryPilot(market, undefined, { shareLinks: true });
    const review = await createController().assess_requirements(input);
    assert.equal(review.ruleCoverage.missing, 0);
    const feature = market === 'tob' ? 'team-link' : 'person-link';
    const row = review.rows.find(item => item.id === feature);
    assert.deepEqual(row.ruleCoverage.linked['risk-link-derivatives'],
      ['journey:revoked:download-bytes', 'journey:revoked:preview-bytes']);
    assert.deepEqual(row.ruleCoverage.linked['risk-share-link'], ['journey:revoked:readable']);
    const { plan } = await freezeGallery(t, input, 17);
    const replay = plan.scenarios.filter(s => s.featureId === feature && s.input.journey === 'revoked');
    assert.equal(replay.length, 1);
    assert.equal(replay[0].layer, 'web-e2e');
    assert.ok(replay[0].rules.includes('risk-link-derivatives') && replay[0].rules.includes('risk-share-link'));
    assert.deepEqual(replay[0].expect.facts,
      { readable: false, metadata: false, 'download-bytes': 0, 'preview-bytes': 0 });
    const rule = get(input.brief, feature);
    delete rule.checks['risk-link-derivatives'];
    assert.throws(() => inspectRequirements(input.brief, { ...run, market }), /risk-link-derivatives/);
  }
});

test('a missing or vacuous rule cannot hide behind an otherwise complete scenario list', () => {
  const partial = galleryPilot('tob').brief;
  delete get(partial,'team-login').checks;
  assert.throws(() => inspectRequirements(partial,run), /team-login\/decision:identity/);
  for (const [edit, why] of [
    [r => delete r.checks.duplicates, /decision:duplicates/],
    [r => r.checks.duplicates = ['success:notices'], /journey/],
    [r => delete r.checks['risk-social'], /risk-social/],
    [r => r.checks['risk-feedback'] = ['profile:readable'], /feedback/],
    [r => delete r.exceptions[0].facts, /edge:3/],
    [r => delete r.facts, /success/],
    [r => delete r.checks, /decision:relationship/],
    [r => r.checks.relationship = ['edge:33:readable'], /未找到/],
    [r => r.checks.relationship = { outside: 'not relevant' }, /已纳入/],
    [r => r.checks.payment = ['profile:notices'], /未声明/],
    [r => r.checks.duplicates.push('profile:notices'), /重复引用/],
    [r => r.effects.unrelated = 'write', /write/],
  ]) {
    const { brief } = galleryPilot('toc');
    edit(get(brief, 'person-approve'));
    assert.throws(() => inspectRequirements(brief, run), why);
  }
});

test('mixed products require context boundaries. Scope exclusions and unbound imported rules remain separate', () => {
  const { brief } = galleryPilot('tob');
  const mixed = { ...run, market: 'mixed' };
  assert.throws(() => inspectRequirements(brief, mixed), /risk-shared-account/);
  for (const rule of brief.assurance.rules) {
    rule.checks['risk-shared-account'] = { outside: 'The pilot has no personal workspace for this operation.' };
  }
  const report = inspectRequirements(brief, mixed);
  assert.equal(requirementSummary(report).ruleCoverage.excluded, 8);
  assert.doesNotThrow(() => requireRuleCoverage(report.rows));
  const old = inspectRequirements(example, run);
  assert.deepEqual(requirementSummary(old).ruleCoverage, { missing: 8, excluded: 1, linked: 0 });
  assert.throws(() => requireRuleCoverage(old.rows), /decision:conflict/);
  assert.equal(requirementSummary(inspectRequirements(example, { ...run, protocolVersion: 15 })).ruleCoverage, undefined);
});

test('an incremental preflight counts only changed flows and rejects cross-feature witnesses', () => {
  const { brief } = galleryPilot('tob');
  brief.changedFlowIds = ['flow-team-subscribe'];
  brief.assurance.rules = [get(brief,'team-subscribe')];
  const incremental = { ...run, mode: 'incremental' };
  const report = inspectRequirements(brief, incremental);
  assert.deepEqual(report.rows.filter(row => row.ruleCoverage).map(row => row.id), ['team-subscribe']);
  assert(report.rows.find(r => r.ruleCoverage).ruleCoverage.linked['risk-team-billing']);
  brief.assurance.rules[0].checks.duplicates = ['journey:replay:sessions'];
  assert.throws(() => inspectRequirements(brief, incremental), /未找到/);
});

async function freezeGallery(t, { brief, productMarkdown }, protocolVersion) {
  const cwd = await mkdtemp(join(tmpdir(),'af-rules-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const current = { ...run, protocolVersion, modulePlan: planModules(brief, run),
    specification: { materialized: contentDigest({brief,productMarkdown}) } };
  await mkdir(join(cwd,'.appfoundry'));
  await mkdir(join(cwd,'tests/appfoundry'),{recursive:true});
  await writeFile(join(cwd,paths.brief),JSON.stringify(brief));
  await writeFile(join(cwd,paths.product),productMarkdown);
  current.planDigest = await preparePlan(cwd, current);
  await verifyFreeze(cwd,current);
  return { cwd, current, plan: await readJSON(cwd, paths.scenarioPlan) };
}

test('v16 freezes the common driver, dispatches only matching scenarios and reports a failed fact in each affected rule', async t => {
  const { cwd, current, plan } = await freezeGallery(t, galleryPilot('toc'), 16);
  const profile = plan.scenarios.filter(s => s.input.profile);
  assert.equal(profile.length,93);
  assert.equal(profile.filter(s => s.rules.includes('risk-feedback')).length,21);
  for (const s of profile) {
    assert.equal(driverFor(plan,s),'follow-approval');
    assert.equal(driverFor({version:1},s),s.layer);
    assert.equal(driverFor(plan,{...s,layer:'native-e2e'}),'native-e2e');
    assert(s.rules.includes('decision:duplicates'));
    assert.equal(s.input.resource,'relationship');
    if (s.layer === 'web-e2e') assert.equal(s.expect.facts.feedback,s.expect.outcome === 'accept' ? 'approved' : 'stale');
  }
  assert.match(adapterGuide(current), /openDriver/);
  assert(!adapterGuide({...current,protocolVersion:15}).includes('openDriver'));
  for (const file of ['backend','web-e2e']) await writeFile(join(cwd,'tests/appfoundry/'+file+'.mjs'), 'export {}');
  await assert.rejects(scenarioChecks(cwd,current),/follow-approval.mjs/);
  await writeFile(join(cwd,'tests/appfoundry/follow-approval.mjs'),'export {}');
  const checks = await scenarioChecks(cwd,current);
  const failed = profile.find(s => s.layer === 'web-e2e' && s.expect.facts.feedback === 'stale');
  const report = summarizeScenarios(checks,checks.map(c => ({ ...c,
    passed: !c.coverage.rows.some(r => r.id === failed.id),
    scenarios: { passed: c.coverage.rows.map(r => r.id).filter(id => id !== failed.id) } })));
  const web = report.find(x => x.layer === 'web-e2e');
  assert.deepEqual(web.rules.find(x => x.id === 'person-approve/risk-feedback'),
    { id:'person-approve/risk-feedback', expected:21, passed:20 });
  assert(!web.complete);
  assert(report.find(x => x.layer === 'backend').complete);
  await writeFile(join(cwd,paths.followApproval),'export {}');
  await assert.rejects(verifyFreeze(cwd,current),/follow-approval.mjs/);
});
