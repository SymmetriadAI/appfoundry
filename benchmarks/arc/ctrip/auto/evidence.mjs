// Publish only the first committed site, its approved inputs and compact
// measurements. The worker store, local paths and raw browser logs stay local.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approvalDigest, contentDigest, sourceLedger } from '../../../../lib/assurance.mjs';
import { flightScore, verifyFlightStudy } from '../../../../lib/arc-benchmark/flight-study.mjs';
import { pairCases } from '../../../../lib/arc-benchmark/runner.mjs';
import { inspectRequirements, requirementSummary } from '../../../../lib/requirements.mjs';
import { reviewProbes } from '../../../../lib/review-probes.mjs';
import { fingerprint, readSite, snapshot } from './score.mjs';
import { answers } from './answers.mjs';
import { renderReport } from './report.mjs';
import { collectStops } from './traces.mjs';

const root = resolve('test-results/arc-auto/candidate');
const json = async (base,name) => JSON.parse(await readFile(join(base,name)));
const sha = data => createHash('sha256').update(data).digest('hex');
const spec = ['PRODUCT.md','brief.json','acceptance.json'];
const studyProtocol = new URL('../protocol.json',import.meta.url);

export async function checkEvidence(base = root) {
  const load = name => json(base,name);
  const record = await load('record.json');
  const score = await load('score.json');
  const protocol = await readFile(studyProtocol);
  assert.equal(sha(protocol),record.protocol);
  const {idea,revision,expected,model} = JSON.parse(protocol);
  const discovery = await load('discovery.json');
  const {request,confirmation,probes,bank,audits} = discovery;
  assert.equal(request.idea,idea);
  assert.equal(request.id,record.runId);
  assert.deepEqual(request.model,model);
  assert.equal(bank,contentDigest(answers));
  for (const [topic,answer] of Object.entries(answers)) {
    const id = 'scope-air-'+topic;
    assert(request.conversation.some(round=>round.questions.some(q=>q.id===id) &&
      round.answers.some(a=>a.id===id && a.answer===answer)));
  }
  assert(confirmation.simulated && confirmation.decision==='approve');
  assert.equal(confirmation.expectedDigest,record.approval);
  assert.equal(confirmation.runId,record.runId);
  assert.equal(record.track,'auto-v'+request.protocolVersion);
  const finalAudit = audits.at(-1);
  assert.equal(finalAudit.findings,0);
  assert.equal(finalAudit.reviewed+finalAudit.unchanged,confirmation.sources);
  assert.equal(finalAudit.probes,probes?.length ?? 0);
  const frozen = await readFile(join(base,'frozen-spec.json'));
  assert.equal(sha(frozen),record.plan);
  const {files,runId} = JSON.parse(frozen);
  assert.equal(runId,record.runId);
  for (const file of spec) assert.equal(sha(await readFile(join(base,file))),files['.appfoundry/'+file]);
  const brief = await load('brief.json');
  const productMarkdown = await readFile(join(base,'PRODUCT.md'),'utf8');
  assert.equal(sourceLedger(request,productMarkdown).length,confirmation.sources);
  const report = requirementSummary(inspectRequirements(brief,request));
  assert.equal(report.pending,0);
  assert.deepEqual(report.scope.items.filter(s=>s.status==='included').map(s=>s.id).sort(),Object.keys(answers).sort());
  assert.equal(report.ruleCoverage.missing,0);
  assert.deepEqual(report.ruleCoverage,confirmation.rules);
  assert.equal(approvalDigest({revision:confirmation.revision,brief,productMarkdown,probes},request),record.approval);
  const plan = await load('acceptance.json');
  const links = brief.assurance.links.map(({source,targets})=>({id:source,targets}));
  for (const p of reviewProbes(probes ?? [],links,brief)) {
    assert(plan.cases.some(c=>c.featureIds?.includes(p.feature) && c.source===p.source &&
      c.expected===p.expected && contentDigest(c.steps)===contentDigest(p.steps)));
  }
  assert.equal(fingerprint(await readSite(join(base,'site'))),record.candidate);
  for (const [key,value] of Object.entries(record)) assert.equal(score[key],value);
  assert.equal(score.revision,revision);
  assert.equal(score.totals.unrun,0);
  assert.equal(score.totals.total,expected.scenarios);
  assert.equal(score.totals.requirements,expected.leaves);
  assert.equal(score.groups.length,expected.groups);
  const stops = await load('stops.json');
  assert.equal(stops.protocol,record.protocol);
  assert.equal(stops.revision,revision);
  assert(stops.stops.every(s=>s.count===s.ids.length));
  assert.deepEqual(stops.stops.flatMap(s=>s.ids).sort(),score.cases.filter(c=>c.status!=='passed').map(c=>c.id).sort());
  return {record,score,report,discovery,stops:stops.stops};
}

async function publish(home,raw,out,study) {
  const run = await json(home,'run.json');
  const lock = await json(home,'lock.json');
  assert.equal(lock.protocol,study.hash);
  const src = join(home,'candidate');
  const record = await json(src,'record.json');
  assert.equal(run.checkpoint,record.commit);
  assert.equal(run.specification.commit,record.specCommit);
  assert.equal(run.planDigest,record.plan);
  const site = snapshot(run.workspace,record.commit);
  assert.equal(fingerprint(site),record.candidate);
  const {id,idea,protocolVersion,platforms,mode,conversation,workflow,market} = run;
  const request = {id,idea,protocolVersion,platforms,mode,conversation,workflow,market,model:run.models.discovery};
  const events = (await readFile(join(home,'trial.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  const audits = events.filter(e=>e.type==='scope-audit').map(e=>({at:e.at,...JSON.parse(e.message)}));
  const discovery = {request,bank:lock.answers,confirmation:await json(home,'approval.json'),probes:run.specification.probes,
    audits,recoveries:events.filter(e=>['recovery','site-recovery'].includes(e.type))
      .map(e=>({at:e.at,stage:e.type==='recovery'?'discovery':'prototype',digest:e.message})),
    retries:events.filter(e=>['auto-retry','retry'].includes(e.type)).map(e=>({at:e.at,automatic:e.type==='auto-retry'})),
    approvedAt:run.specification.acceptedAt};
  const frozen = execFileSync('git',['show',record.commit+':.appfoundry/frozen-spec.json'],{cwd:run.workspace});
  const pending = await mkdtemp(join(home,'evidence-'));
  const save = async (name,data) => {
    const path = join(pending,name);
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,data,{flag:'wx'});
  };
  for (const [name,data] of site) await save('site/'+name,data);
  for (const name of [...spec,'record.json','views.json','score.json','1440.png','390.png']) {
    await save(name,await readFile(join(src,name)));
  }
  await save('frozen-spec.json',frozen);
  // Preserve the exact raw simulation transcript used by the digest.
  const transcript = JSON.stringify(discovery,null,2).replace(/[^\x00-\x7f]/g,
    ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
  await save('discovery.json',transcript+'\n');
  await save('stops.json',await readFile(join(raw,'stops.json')));
  const evidence = await checkEvidence(pending);
  await save('report.html',renderReport({...evidence,study}));
  await mkdir(dirname(out),{recursive:true});
  await rename(pending,out);
}

export async function archiveTrial(home,raw,out=join(home,'evidence')) {
  assert.equal(dirname(raw),resolve('test-results/arc-runs'));
  assert(/^ctrip-score-[\w-]+$/.test(basename(raw)));
  const study = await verifyFlightStudy();
  const score = await json(join(home,'candidate'),'score.json');
  const report = await json(raw,'ctrip.json');
  const paired = pairCases(study.cases,report);
  const computed = flightScore(study,{scope:'ctrip',revision:study.revision,applications:[{app:'ctrip',cases:paired}]});
  for (const [key,value] of Object.entries(computed)) assert.deepEqual(score[key],value);
  // Process upstream traces only after the immutable candidate has a complete score.
  const existing = await json(out,'record.json').catch(e=>{if(e.code!=='ENOENT')throw e;});
  if (!existing) {
    const output = await collectStops(raw,study,report,paired);
    await writeFile(join(raw,'stops.json'),JSON.stringify(output,null,2)+'\n');
    await publish(home,raw,out,study);
  }
  const evidence = await checkEvidence(out);
  assert.deepEqual(evidence.record,await json(join(home,'candidate'),'record.json'));
  assert.deepEqual(evidence.score,score);
  assert.deepEqual(evidence.stops,(await json(raw,'stops.json')).stops);
  assert.equal(await readFile(join(out,'report.html'),'utf8'),renderReport({...evidence,study}));
  console.log('Report',join(out,'report.html'));
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.argv.length>2) {
    assert.equal(process.argv.length,4,'Specify a trial and its raw score directory');
    await archiveTrial(resolve(process.argv[2]),resolve(process.argv[3]),root);
  }
  const evidence = await checkEvidence();
  const {score,report} = evidence;
  const study = await verifyFlightStudy();
  assert.equal(await readFile(join(root,'report.html'),'utf8'),renderReport({...evidence,study}));
  assert.deepEqual(score.cases.map(c=>c.id),study.cases.map(c=>c.id));
  const rows=study.cases.map((item,index)=>({...item,...score.cases[index]}));
  const computed = flightScore(study,{scope:'ctrip',revision:study.revision,applications:[{app:'ctrip',cases:rows}]});
  assert.deepEqual(score.groups,computed.groups);
  assert.deepEqual(score.totals,computed.totals);
  console.log(report.rows.length,'features',score.totals);
  console.table(score.groups);
}
