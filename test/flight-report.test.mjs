import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { flightScore } from '../lib/arc-benchmark/flight-study.mjs';
import { renderReport } from '../benchmarks/arc/ctrip/auto/report.mjs';
import { lastStep } from '../benchmarks/arc/ctrip/auto/traces.mjs';

test('read long traces without a capture limit and ignore teardown and unrelated frames',async()=>{
  const step=(line,title='Click',file='/arc/ctrip/tests/ui.ts')=>
    JSON.stringify({type:'before',title,stack:[{file,line}]})+'\n';
  function* events() {
    yield step(2);
    const chunk=JSON.stringify({type:'after',text:'x'.repeat(8192)})+'\n';
    for(let i=0;i<1024;i++) yield chunk;
    yield step(20).slice(0,7);
    yield step(20).slice(7);
    yield step(25,'Fixture teardown');
    yield step(30,'After','/unrelated.ts');
  }
  assert.equal(await lastStep(Readable.from(events())),'ui.ts:20');
  assert.equal(await lastStep(Readable.from([])),'unavailable');
  await assert.rejects(lastStep(Readable.from(['{'])),SyntaxError);
});

test('offline report distinguishes partial leaves and escapes study text and trace labels',()=>{
  const cases=['passed','timedOut','failed'].map((status,index)=>({
    id:'SCN-'+index, requirement:'REQ-1.'+(index===2?2:1), status, ms:187,
    title:'REQ-1.1: Test <script>alert(1)</script>',
  }));
  const study={hash:'frozen',revision:'pinned',groups:[{id:'REQ-1',name:'订单'}],
    cases:cases.map(({id,requirement,title})=>({id,requirement,title}))};
  const score=flightScore(study,{revision:'pinned',scope:'ctrip',applications:[{app:'ctrip',cases}]});
  const input={study,score:{...score,track:'auto',commit:'abcdef'},
    discovery:{request:{conversation:[]},confirmation:{sources:0}},
    report:{scope:{items:[]},rows:[]},stops:[{location:'test" onclick="alert(1)',count:2,ids:['SCN-1','SCN-2']}]};
  const page=renderReport(input);
  assert.match(page,/33\.33%/);
  assert.match(page,/0 \/ 2 项完成/);
  assert.equal(page.match(/<tr data-group=/g).length,3);
  assert.match(page,/&lt;script&gt;/);
  assert.doesNotMatch(page,/<script>alert| onclick="/);
  study.cases.reverse();
  assert.throws(()=>renderReport(input));
});
