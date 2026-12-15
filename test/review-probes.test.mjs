import test from 'node:test';
import assert from 'node:assert/strict';
import { addReviewCases, reviewProbes, reviewFrame, reviewChanges, changeList, unresolved } from '../lib/review-probes.mjs';

test('review cases require an existing source-to-feature link and retain the actual flow',()=>{
  const ledger=[{id:'s1',targets:['checkout.fee']},{id:'s2',targets:['login']}];
  const brief={flows:[{id:'buy',platform:'web',features:[{id:'checkout'},{id:'login'}]}]};
  const probe={source:'s1',feature:'checkout',steps:['Select a fare'],expected:'Show taxes before submit'};
  assert.throws(()=>reviewProbes([{...probe,source:'s2'}],ledger,brief));
  const cases=[{id:'review-probe-1'}];
  addReviewCases(cases,brief.flows,reviewProbes([probe],ledger,brief));
  assert.deepEqual(cases[1],{id:'review-probe-2',kind:'functional',platform:'web',flowIds:['buy'],
    featureIds:['checkout'],source:'s1',steps:probe.steps,expected:probe.expected});
});

test('a new or changed witness invalidates every source linked to that feature',()=>{
  const ids=['search','checkout','settings'];
  const sample={brief:{audiences:[{id:'traveler'}],flows:ids.map(id=>({id,features:[{id}]})),
    assurance:{rules:ids.map(feature=>({feature})),links:[]}},
    ledger:[{id:'idea-1',targets:['search','checkout']},{id:'prd-1',targets:['checkout.fee']},
      {id:'prd-2',targets:['search']},{id:'prd-3',targets:['settings']}]};
  const frame=s=>reviewFrame(s.brief,s.ledger);
  const original=frame(sample);
  const fixed=structuredClone(sample.brief);
  fixed.assurance.rules[1].facts={amount:10};
  assert.deepEqual(changeList(sample.brief,fixed),['brief.rule.checkout.facts']);
  assert.equal(reviewChanges(undefined,original),undefined);
  assert.equal(reviewChanges(original,original),undefined);
  for (const change of [
    s=>{s.brief.assurance.rules[1].facts={amount:10};},
    s=>{s.ledger[1].text='Revised fee';},
    s=>{s.brief.flows[1].features[0].expected='Display fee before confirmation';},
    s=>{s.brief.flows[1].trigger='Select fare';},
  ]) {
    const next=structuredClone(sample);
    change(next);
    assert.deepEqual(reviewChanges(original,frame(next)),{changed:['idea-1','prd-1'],affected:['checkout']});
  }
  const revised=structuredClone(sample);
  revised.ledger[1].targets=['search'];
  assert.deepEqual(reviewChanges(original,frame(revised)).changed,['idea-1','prd-1','prd-2']);
  revised.brief.audiences[0].id='guest';
  assert.equal(reviewChanges(original,frame(revised)),undefined);
  revised.ledger.pop();
  assert.equal(reviewChanges(original,frame(revised)),undefined);
});

test('every outstanding review item needs an independent resolution with evidence',()=>{
  const items=['Incorrect authority','Missing return control'];
  const resolutions=[{item:1,resolved:true,evidence:'Member check before action'},
    {item:2,resolved:false,evidence:'No control in completed state'}];
  assert.deepEqual(unresolved(items,resolutions),['Missing return control — No control in completed state']);
  assert.throws(()=>unresolved(items,resolutions.slice(1)));
  assert.throws(()=>unresolved(items,[resolutions[0],resolutions[0]]));
  assert.throws(()=>unresolved(items,[resolutions[0],{item:2,resolved:true,evidence:' '}]));
});
