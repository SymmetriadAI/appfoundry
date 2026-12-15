import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fixture } from '../test-support/discovery-fixture.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { fingerprint, freeze, probe, readSite, restoreSite, serve, snapshot } from '../benchmarks/arc/ctrip/auto/score.mjs';
import { approveTrial, topicReplies } from '../benchmarks/arc/ctrip/auto/traveler.mjs';
import { validateStagePlan } from '../lib/stage-plan.mjs';
import { staticCheckpoint } from '../lib/static-checkpoint.mjs';
import { inventory, scopeDirection, scopeSchema, entrySchema } from '../lib/domain-scope.mjs';
import { approvalDigest } from '../lib/assurance.mjs';
import { reviewProbes } from '../lib/review-probes.mjs';

test('literal status tabs are distinguishable from unresolved scope answers', () => {
  for (const name of ['Pending','待确认']) {
    const tab = {state:'default',role:'tab',name,within:{role:'region',name:'Reimbursement vouchers'}};
    assert.deepEqual(entrySchema.parse(tab),tab);
    assert.equal(scopeDirection(name),'open');
    assert(!scopeSchema.safeParse({profile:'custom',items:{status:{status:'excluded',reason:name,evidence:'out of scope'}}}).success);
  }
  for (const name of ['','TBD','?']) assert(!entrySchema.safeParse({role:'tab',state:'ready',name}).success);
});

test('the first static build requires a frozen Web plan at integration', () => {
  const run = { platforms: ['web'], mode: 'new', planDigest: 'frozen' };
  assert.match(staticCheckpoint({ run, stage: 'integration' }), /site\/index.html/);
  assert.throws(() => staticCheckpoint({ run, stage: 'prototype' }), /frozen Web plan/);
  for (const change of [{ planDigest: null }, { mode: 'incremental' }, { platforms: ['mobile'] }]) {
    assert.throws(() => staticCheckpoint({ run: { ...run, ...change }, stage: 'integration' }), /frozen Web plan/);
  }
});

test('traveler responds only to the matching topic and cannot waive approval',()=>{
  const {topics}=inventory({protocolVersion:16,idea:'Book flights',mode:'new'});
  const replies=topicReplies(topics.map(t=>({id:t.questionId})));
  assert.equal(replies.length,13);
  assert(replies.every(r=>r.answer.startsWith('Include') && r.answer.length<6000));
  assert.throws(()=>topicReplies([{id:'scope-air-unknown'}]));
  assert.throws(()=>approveTrial({protocolVersion:16,status:'waiting'}));
});

test('review test obligations survive repair and are bound to approval, feature and frozen plan',
  {skip:process.platform==='win32',timeout:45000}, async t=>{
    const {worker,controller,home}=await fixture(t,{staticCheckpoint:true,reviewProbes:true});
    const {id:runId}=await controller.start({title:'AppFoundry',platforms:['web'],
      idea:'介绍页提供本地启动和可复制命令',scopeTopics:[{id:'install',label:'本地启动',challenge:'权限失败时仍可复制'}]});
    const next=async()=>{
      assert(await worker.tick());
      const current=await controller.get({runId});
      assert.notEqual(current.status,'failed',current.error);
      return current;
    };
    for (const answer of ['纳入本地启动链接和复制命令','选中文本以便手动复制']) {
      const waiting=await next();
      await controller.answer({runId,answers:[{id:waiting.questions[0].id,answer}]});
    }
    const pending=await next();
    const review=pending.requirementsReview;
    assert.match(review.productMarkdown,/手动复制/);
    assert.equal(review.probes.length,1);
    for (const diff of [{source:'missing'},{feature:'missing'},{steps:[]},{expected:''}]) {
      assert.throws(()=>reviewProbes([{...review.probes[0],...diff}],review.ledger,review.brief));
    }
    const stale=approvalDigest({...review,probes:[]},pending);
    await assert.rejects(controller.review_requirements({runId,expectedDigest:stale,decision:'approve'}),{status:409});
    await controller.review_requirements({runId,expectedDigest:review.digest,decision:'approve'});
    await next();
    let current = await next();
    while (current.currentStage !== 'verify') current = await next();
    await freeze(home,current,{protocol:'local'});
    const plan=JSON.parse(await readFile(join(home,'candidate/acceptance.json')));
    const extra=plan.cases.find(c=>c.id==='review-probe-1');
    assert.deepEqual(extra.featureIds,['copy-setup']);
    assert.equal(extra.expected,review.probes[0].expected);
    assert.deepEqual(extra.steps,review.probes[0].steps);
    assert.deepEqual(extra.facts, { selected: true });
    execFileSync('git', ['checkout', '--quiet', '--detach', current.checkpoint], { cwd: current.workspace });
    extra.expected = 'Weaker condition';
    await writeFile(join(current.workspace, '.appfoundry/acceptance.json'), JSON.stringify(plan));
    await assert.rejects(validateStagePlan(current.workspace, current), /Preserve the independent acceptance case review-probe-1/);
  });

test('resumed draft must pass validation, independent review and confirmation again',
  {skip:process.platform==='win32',timeout:30000}, async t=>{
    let draft;
    const {worker,controller}=await fixture(t,{reviewProbes:true,resumeDraft:()=>draft});
    const options={title:'AppFoundry',platforms:['web'],
      idea:'介绍页提供本地启动和可复制命令',scopeTopics:[{id:'install',label:'本地启动',challenge:'权限失败时仍可复制'}]};
    async function replay() {
      const {id:runId}=await controller.start(options);
      for (const answer of ['纳入本地启动链接和复制命令','选中文本以便手动复制']) {
        assert(await worker.tick());
        const waiting=await controller.get({runId});
        await controller.answer({runId,answers:[{id:waiting.questions[0].id,answer}]});
      }
      return runId;
    }
    const first=await replay();
    assert(await worker.tick());
    const {requirementsReview}=await controller.get({runId:first});
    const runId=await replay();
    draft={'PRODUCT.md':requirementsReview.productMarkdown,'brief.json':JSON.stringify(requirementsReview.brief)};
    assert(await worker.tick());
    const resumed=await controller.get({runId});
    assert.equal(resumed.status,'waiting',resumed.error);
    assert(!resumed.specification);
    assert.equal(resumed.requirementsReview.digest,requirementsReview.digest);
    assert.equal(resumed.requirementsReview.probes.length,1);
  });

test('all-flow checkpoint preserves review and is runnable from the pinned Git tree before acceptance',
  {skip:chromiumUnavailable || process.platform==='win32',timeout:45000}, async t=>{
    const original = process.env.APPFOUNDRY_CHECK_RUNNER;
    t.after(() => {
      if (original === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER;
      else process.env.APPFOUNDRY_CHECK_RUNNER = original;
    });
    process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
    const {worker,controller,home} = await fixture(t,{staticCheckpoint:true});
    const request = { title:'AppFoundry', platforms:['web'], idea:'介绍页提供本地启动和可复制命令',
      scopeTopics:[{id:'install',label:'本地启动',challenge:'拒绝剪贴板权限后仍能获取完整命令'}] };
    await assert.rejects(controller.start({...request,workflow:'standard'}),{status:400});
    const {id:runId}=await controller.start(request);
    const tick=async()=>{
      assert(await worker.tick());
      const current=await controller.get({runId});
      assert.notEqual(current.status,'failed',current.error);
      return current;
    };
    for (const answer of ['纳入本地启动链接和复制命令','选中文本以便手动复制']) {
      const waiting=await tick();
      await controller.answer({runId,answers:[{id:waiting.questions[0].id,answer}]});
    }
    const pending=await tick();
    await controller.review_requirements({runId,decision:'approve',expectedDigest:pending.requirementsReview.digest});
    await tick();
    let checkpoint=await tick();
    while (checkpoint.currentStage !== 'verify') checkpoint=await tick();
    assert.equal(checkpoint.status,'queued');
    assert.equal(checkpoint.representativeFirst,undefined);
    assert.equal(checkpoint.deliveryCommit,null);
    const record=await freeze(home,checkpoint,{protocol:'local'});
    const files=await readSite(join(home,'candidate/site'));
    assert.equal(fingerprint(files),record.candidate);
    assert.equal(fingerprint(snapshot(checkpoint.workspace,checkpoint.checkpoint)),record.candidate);
    const source=join(home,'candidate');
    await mkdir(join(source,'.appfoundry'));
    for (const file of ['brief.json','PRODUCT.md','requirements.json']) {
      await copyFile(join(source,file),join(source,'.appfoundry',file));
    }
    const target=await mkdtemp(join(home,'restored-'));
    await assert.rejects(restoreSite(source,target,checkpoint));
    const interrupted={...checkpoint,currentStage:'integration'};
    assert.equal(await restoreSite(source,target,interrupted),record.candidate);
    assert.equal(fingerprint(await readSite(join(target,'site'))),record.candidate);
    await writeFile(join(source,'.appfoundry','PRODUCT.md'),'Another scope');
    await assert.rejects(restoreSite(source,target,interrupted),{code:'ERR_ASSERTION'});
    const views=await serve(files,url=>probe(url,home));
    assert(views.every(v=>v.interactive && !v.errors.length));
    const after=await tick();
    assert.equal(after.planDigest,checkpoint.planDigest);
    assert.equal(after.status,'queued');
  });
