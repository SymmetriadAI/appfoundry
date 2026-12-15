// Run from the repository root. Only the evaluator reads the study files.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, appendFile, copyFile, readdir, stat } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { verifyFlightStudy } from '../../../../lib/arc-benchmark/flight-study.mjs';
import { STAGE_IDS } from '../../../../lib/catalog.mjs';
import { createController } from '../../../../lib/engine.mjs';
import { createStore } from '../../../../lib/store.mjs';
import { createWorker } from '../../../../lib/worker.mjs';
import { executeStage } from '../../../../lib/stages.mjs';
import { contentDigest } from '../../../../lib/assurance.mjs';
import { fileExists, within } from '../../../../lib/stage-files.mjs';
import { answers } from './answers.mjs';
import { reply, approveTrial } from './traveler.mjs';
import { recoveryDecision } from './recovery.mjs';
import { archiveTrial } from './evidence.mjs';
import { fingerprint, freeze, readSite, score, restoreSite, snapshot } from './score.mjs';

const root = resolve('test-results/arc-runs');
const protocol = JSON.parse(await readFile(new URL('../protocol.json', import.meta.url)));
const study = await verifyFlightStudy();
const parent = process.argv[2];
await mkdir(root, { recursive: true });
const home = parent ? resolve(parent) : await mkdtemp(join(root, 'flight-auto-'));
assert.equal(dirname(home), root);
console.log(home);
const store = createStore({home, url:'', key:''});
const api = createController(store);
const lock = { protocol: study.hash, revision: study.revision, cases: study.cases.map(c => c.id), answers: contentDigest(answers) };
const write = (file, data) => writeFile(join(home,file), JSON.stringify(data,null,2)+'\n');
const log = async (type, message) => {
  const at = new Date().toISOString();
  console.log(at, type, message.slice(0,160));
  await appendFile(join(home,'trial.jsonl'), JSON.stringify({ at, type, message })+'\n');
};
if (!parent) {
  await write('lock.json',lock);
  await api.start({ title: 'Ctrip Travel', idea: protocol.idea, mode: 'new',
    platforms: ['web'], maxRepairs: 0, models: Object.fromEntries(
      STAGE_IDS.map(stage => [stage, protocol.model])) });
} else assert.deepEqual(JSON.parse(await readFile(join(home,'lock.json'))),lock);
const {runs} = await api.list();
assert.equal(runs.length,1);
const runId = runs[0].id;
const candidate = join(home,'candidate');
const read = async name => JSON.parse(await readFile(join(candidate,name)));
async function archive() {
  const folder = await read('raw-directory.json').catch(e=>{if(e.code!=='ENOENT')throw e;});
  // Older runs printed their raw directory to stdout without persisting it.
  if (folder) await archiveTrial(home,join(root,folder));
  else console.log('Use auto/evidence.mjs with the trial and raw score directories to archive this earlier run.');
}
const record = await read('record.json').catch(e=>{if(e.code!=='ENOENT')throw e;});
if (record) {
  const current = await api.get({runId});
  assert.equal(record.runId,runId);
  assert.equal(record.protocol,study.hash);
  assert.equal(record.commit,current.checkpoint);
  assert.equal(record.approval,current.specification.digest);
  assert.equal(record.plan,current.planDigest);
  const files = await readSite(join(candidate,'site'));
  assert.equal(fingerprint(files),record.candidate);
  assert.equal(fingerprint(snapshot(current.workspace,current.checkpoint)),record.candidate);
  const scored = await read('score.json').catch(e=>{if(e.code!=='ENOENT')throw e;});
  if (scored) {
    for (const [key,value] of Object.entries(record)) assert.equal(scored[key],value);
    assert.deepEqual(scored.cases.map(c=>c.id),lock.cases);
    console.log('Already scored',scored.totals);
  } else await score(files,candidate,record);
  await archive();
  process.exit(0);
}
let retrying, interrupted;
const history = async ()=>(await readFile(join(home,'trial.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
async function lastFeedback(stage) {
  const events = await history();
  return events.findLast(e=>['requirements-repair','requirements-unresolved'].includes(e.type) && e.at>=stage.startedAt)?.message;
}
const worker = createWorker(store, {home, executeStage: async ctx => {
  try {
    let recovery;
    if (ctx.stage==='integration' && interrupted?.site && ctx.run.planDigest) {
      await log('site-recovery',await restoreSite(interrupted.site,ctx.cwd,ctx.run));
    }
    if (ctx.stage === 'discovery' && ctx.run.stages.discovery.attempt === retrying + 1) {
      const previous = interrupted?.directory ?? join(home,'drafts',String(retrying));
      if (await fileExists(previous,'PRODUCT.md') && await fileExists(previous,'brief.json')) {
        recovery = {};
        for (const file of ['PRODUCT.md','brief.json']) {
          recovery[file] = await readFile(await within(previous,file),'utf8');
        }
        await log('recovery',contentDigest(recovery));
      }
    }
    return await executeStage({ ...ctx, discoveryRepairs: 8, retryRouting:true, reviewProbes: true, staticCheckpoint: true,
      recovery, recoveryFeedback: recovery && interrupted?.feedback, benchmarkWithoutLibrary: true, onEvent: async e => {
        if (e.type !== 'log') await log(e.type, e.message ?? '');
        return ctx.onEvent(e);
      } });
  } finally {
    if (ctx.stage === 'discovery') {
      const base = join(home,'drafts',String(ctx.run.stages.discovery.attempt));
      await mkdir(base,{recursive:true});
      for (const file of ['PRODUCT.md','brief.json']) {
        const path = join('.appfoundry',file);
        if (await fileExists(ctx.cwd,path)) await copyFile(await within(ctx.cwd,path),join(base,file));
      }
    }
  }
}});
for (;;) {
  const run = await api.get({runId});
  assert.equal(run.idea, protocol.idea);
  assert.equal(run.workflow,'relaxed');
  assert.deepEqual(run.models.discovery,protocol.model);
  assert.deepEqual(run.models.prototype,protocol.model);
  await write('run.json',run);
  await log(run.currentStage,run.status + ' round ' + run.conversation.length);
  if (run.status === 'cancelled') break;
  if (run.status === 'running' && parent) {
    const current = (await store.read({runId})).runs[runId];
    assert(current.lease?.expiresAt <= Date.now(),'The previous worker is still active.');
    if (run.currentStage === 'integration' && run.planDigest) {
      const base = join(home,'worktrees',runId);
      const candidates = [];
      for (const name of await readdir(base)) {
        if (!/^integration-[a-f0-9-]+$/.test(name) || !await fileExists(base,join(name,'site/index.html'))) continue;
        const site = await within(base,name,{directory:true});
        candidates.push({site,mtime:(await stat(site)).mtimeMs});
      }
      interrupted=candidates.sort((a,b)=>b.mtime-a.mtime)[0];
    } else if (run.currentStage === 'discovery') {
      retrying = run.stages.discovery.attempt;
      const base = join(home,'worktrees',runId);
      const dirs = [];
      for (const entry of await readdir(base).catch(e=>{if(e.code==='ENOENT')return [];throw e;})) {
        if (!/^discovery-[a-f0-9-]+$/.test(entry)) continue;
        const path = join(entry,'.appfoundry');
        if (await fileExists(base,join(path,'brief.json'))) {
          const directory = await within(base,path,{directory:true});
          dirs.push({directory,mtime:(await stat(directory)).mtimeMs});
        }
      }
      const feedback = await lastFeedback(run.stages.discovery);
      if (dirs.length) interrupted={...dirs.sort((a,b)=>b.mtime-a.mtime)[0],feedback};
    }
    assert(await worker.tick());
    continue;
  }
  if (run.status === 'failed') {
    // Resume only a failed stage with no runnable commit. Never replace a scored candidate.
    const decision = recoveryDecision(run,await history(),{manual: Boolean(parent && !retrying)});
    if (!decision) throw new Error(run.error);
    retrying = run.stages[run.currentStage].attempt;
    interrupted = {feedback:decision.feedback};
    await log(decision.type,run.error);
    await api.retry({runId});
    continue;
  }
  if (run.currentStage === 'verify' && run.planDigest) {
    const snapshot = await freeze(home,run,lock);
    await log('candidate',snapshot.candidate);
    const report = await score(await readSite(join(candidate,'site')),candidate,snapshot);
    await log('score',JSON.stringify(report.totals));
    await archive();
    break;
  }
  if (run.status === 'queued') {
    assert(await worker.tick());
    continue;
  }
  assert.equal(run.status,'waiting');
  if (run.requirementsReview) {
    const approval = approveTrial(run);
    await write('approval.json', { ...approval, simulated: true, revision: run.requirementsReview.revision,
      sources:run.requirementsReview.ledger.length, rules:run.requirements.ruleCoverage });
    await api.review_requirements(approval);
    await log('approved',approval.expectedDigest);
    continue;
  }
  assert(run.questions.length && run.conversation.length < 24);
  const replies = await reply(run,protocol.model);
  await api.answer({runId,expectedRound:run.conversation.length,answers:replies});
}
