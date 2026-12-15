import assert from 'node:assert/strict';
import test from 'node:test';
import { recoveryDecision } from '../benchmarks/arc/ctrip/auto/recovery.mjs';

const run = {status:'failed',currentStage:'discovery',error:'Invalid owner',
  stages:{discovery:{startedAt:'2026-12-12T00:00:00Z'}}};
const issue = {at:'2026-12-12T00:20:00Z',type:'requirements-unresolved',message:'Invalid owner for booking'};

test('an interrupted review uses the full finding and only for the current attempt',()=>{
  assert.deepEqual(recoveryDecision(run,[issue]),{type:'auto-retry',feedback:issue.message});
  assert.equal(recoveryDecision(run,[{...issue,at:'2026-12-11T23:59:00Z'}]),undefined);
  const error = 'Codex CLI failed (1). workspace routing discovery timed out';
  assert.equal(recoveryDecision({...run,error},[{...issue,type:'requirements-repair'}]).feedback,issue.message);
  assert.equal(recoveryDecision({...run,error:'Codex CLI failed (1). invalid model'},[issue]),undefined);
});

test('automatic recovery stops at duplicates, its limit and the first generated application',()=>{
  const prior = {type:'auto-retry',message:run.error};
  assert.equal(recoveryDecision(run,[prior,issue]),undefined);
  assert.equal(recoveryDecision(run,[...Array.from({length:4},(_,i)=>({...prior,message:String(i)})),issue]),undefined);
  assert.equal(recoveryDecision({...run,status:'running'},[issue]),undefined);
  const integrated = { ...run, currentStage: 'integration', planDigest: 'frozen' };
  assert.equal(recoveryDecision(integrated, [issue]), undefined);
  assert.equal(recoveryDecision(integrated, [issue], { manual: true }).type, 'retry');
  assert.equal(recoveryDecision({ ...integrated, currentStage: 'verify' }, [issue], { manual: true }), undefined);
  const app = {...run,currentStage:'prototype'};
  assert.equal(recoveryDecision(app,[issue]),undefined);
  assert.equal(recoveryDecision(app,[issue],{manual:true}).type,'retry');
  assert.equal(recoveryDecision({...app,planDigest:'frozen'},[issue],{manual:true}),undefined);
});
