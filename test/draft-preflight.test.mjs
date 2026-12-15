import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { galleryPilot } from '../lib/gallery-pilot.mjs';
import { draftLimit, restoreDiscoveryDraft, withDraftPreflight } from '../lib/draft-preflight.mjs';

test('restore only unapproved draft inputs and recheck the previous finding',async t=>{
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'af-draft-')));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const run={mode:'new',requirementsPolicy:2};
  const recovery={'brief.json':'{}','PRODUCT.md':'Local booking','acceptance.json':'untrusted'};
  const input={cwd,stage:'discovery',run,recovery,recoveryFeedback:'Check owner'};
  for (const delta of [{specification:{digest:'accepted'}},{planDigest:'frozen'},{mode:'incremental'}]) {
    await assert.rejects(restoreDiscoveryDraft({...input,run:{...run,...delta}}),/Cannot replace/);
  }
  await assert.rejects(restoreDiscoveryDraft({...input,recovery:{'brief.json':'{}'}}),/Missing recovery/);
  assert(!existsSync(join(cwd,'.appfoundry')));
  let calls=0;
  await restoreDiscoveryDraft(input,async feedback=>{
    assert.match(feedback,/^Check owner/);
    calls++;
    return {response:{questions:[]}};
  });
  assert.equal(calls,1);
  for (const name of ['brief.json','PRODUCT.md']) {
    assert.equal(await readFile(join(cwd,'.appfoundry',name),'utf8'),recovery[name]);
  }
  assert(!existsSync(join(cwd,'.appfoundry/acceptance.json')));
});

test('isolated author checker recognizes rules, emits ledger and never enters the handoff', async t => {
  const temp = await mkdtemp(join(tmpdir(),'af-preflight-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const cwd = await realpath(temp);
  const {brief,productMarkdown,...run} = galleryPilot('tob');
  const file = '.appfoundry/check-draft.mjs';
  const check = (...args)=> JSON.parse(execFileSync(process.execPath,[file,...args],{cwd,stdio:'pipe'}));
  await withDraftPreflight(cwd,{...run,mode:'new',protocolVersion:16},undefined, async()=>{
    const save = ()=>writeFile(join(cwd,'.appfoundry/brief.json'),JSON.stringify(brief));
    await writeFile(join(cwd,'.appfoundry/PRODUCT.md'),productMarkdown);
    await save();
    const ledger = check('--ledger');
    assert.equal(check().sources,ledger.length);
    delete brief.assurance.rules[0].checks;
    await save();
    assert.throws(()=>check(),/decision:/);
    await writeFile(join(cwd,'.appfoundry/brief.json'),' '.repeat(draftLimit+1));
    assert.throws(()=>check(),/exceeds 1 MiB/);
  });
  assert(!existsSync(join(cwd,file)));
  await assert.rejects(withDraftPreflight(cwd,run,undefined,()=>{throw Error('cancelled');}),/cancelled/);
  assert(!existsSync(join(cwd,file)));
});
