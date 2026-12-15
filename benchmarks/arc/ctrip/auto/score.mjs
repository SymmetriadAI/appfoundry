import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rename, writeFile, readFile, readdir } from 'node:fs/promises';
import { basename, join, extname } from 'node:path';
import { launchChromium } from '../../../../lib/browser-host.mjs';
import { run as evaluate } from '../../../../lib/arc-benchmark/runner.mjs';
import { flightScore, verifyFlightStudy } from '../../../../lib/arc-benchmark/flight-study.mjs';
import { contentDigest } from '../../../../lib/assurance.mjs';
import { ruleSummary } from '../../../../lib/rule-coverage.mjs';
import { within } from '../../../../lib/stage-files.mjs';

// An expired worker can leave a partly authored site, never a scored one.
// Reuse only regular site files belonging to exactly the approved scope.
export async function restoreSite(source,cwd,run) {
  assert(run.currentStage==='integration' && run.planDigest && run.specification?.materialized);
  const input = async name=>readFile(await within(source,'.appfoundry/'+name),'utf8');
  const brief = JSON.parse(await input('brief.json'));
  const productMarkdown = await input('PRODUCT.md');
  assert.equal(contentDigest({brief,productMarkdown}),run.specification.materialized);
  const approval = JSON.parse(await input('requirements.json')).approval;
  assert.equal(approval.digest,run.specification.digest);
  const files = await readSite(await within(source,'site',{directory:true}));
  await mkdir(join(cwd,'site'));
  for (const [name,data] of files) {
    assert(!name.split('/').some(segment=>segment.startsWith('.')) && !name.includes('\\'));
    const path=join(cwd,'site',name);
    await mkdir(join(path,'..'),{recursive:true});
    await writeFile(path,data,{flag:'wx'});
  }
  return fingerprint(files);
}

// Snapshot immutable Git blobs. Never run an app-provided server or package
// script in the evaluator. Serve the exact same in-memory bytes throughout.
export function snapshot(workspace, commit) {
  assert(/^[0-9a-f]{40,64}$/.test(commit));
  const git = (...args) => execFileSync('git',args,{cwd:workspace,maxBuffer:32*1024*1024});
  const files = new Map();
  for (const line of git('ls-tree','-rz',commit,'--','site/').toString().split('\0').filter(Boolean)) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\tsite\/(.+)$/.exec(line);
    assert(match && !match[2].split('/').some(s=>s.startsWith('.') || !s) && !match[2].includes('\\'), 'Unsafe or invalid site entry');
    files.set(match[2],git('cat-file','blob',match[1]));
  }
  assert(files.has('index.html'));
  return files;
}

export function fingerprint(files) {
  const hash = createHash('sha256');
  for (const name of [...files.keys()].sort()) {
    const data = files.get(name);
    hash.update(JSON.stringify([name,data.length])).update(data);
  }
  return hash.digest('hex');
}

const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.mjs':'text/javascript',
  '.svg':'image/svg+xml', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg',
  '.jpeg':'image/jpeg', '.webp':'image/webp', '.ico':'image/x-icon', '.woff2':'font/woff2', '.avif':'image/avif' };
export async function serve(files, callback) {
  const server = createServer((req,res)=>{
    let name;
    try { name = decodeURIComponent(new URL(req.url,'http://localhost/').pathname.slice(1)); }
    catch { res.writeHead(400).end(); return; }
    if (!name || (!files.has(name) && req.headers.accept?.includes('text/html'))) name = 'index.html';
    if (!files.has(name)) { res.writeHead(404).end(); return; }
    res.writeHead(200,{'Content-Type':types[extname(name)] ?? 'application/octet-stream',
      'Cache-Control':'no-store','Content-Security-Policy':"default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self'; object-src 'none'; base-uri 'self'"});
    res.end(files.get(name));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port+'/';
  try { return await callback(url); }
  finally { server.close(); server.closeAllConnections(); }
}

export async function readSite(dir) {
  const files = new Map();
  for (const f of await readdir(dir,{recursive:true,withFileTypes:true})) {
    if (f.isDirectory()) continue;
    assert(f.isFile());
    const path = join(f.parentPath,f.name);
    files.set(path.slice(dir.length+1),await readFile(path));
  }
  return files;
}

export async function probe(url, out) {
  const browser = await launchChromium();
  const views = [];
  try {
    for (const width of [1440,390]) {
      const page = await browser.newPage({ viewport:{width,height:width===390?844:930}, timezoneId:'Asia/Shanghai' });
      const errors = [];
      page.on('pageerror',error=>errors.push(error.message.slice(0,250)));
      await page.goto(url,{waitUntil:'networkidle'});
      const metrics = await page.evaluate(()=>({ title: document.title, text: document.body.innerText.trim().length,
        interactive: Array.from(document.querySelectorAll('input,button,a[href],select')).filter(el=>el.getClientRects().length).length,
        overflow: document.documentElement.scrollWidth - innerWidth }));
      await page.screenshot({path:join(out,width+'.png'),animations:'disabled'});
      views.push({ width,...metrics,errors });
      await page.close();
    }
    return views;
  } finally { await browser.close(); }
}

export async function score(files, out, record) {
  const study = await verifyFlightStudy();
  assert.equal(study.hash,record.protocol);
  assert.equal(fingerprint(files),record.candidate);
  await mkdir(out,{recursive:true});
  return serve(files,async url=>{
    const views = await probe(url,out);
    await writeFile(join(out,'views.json'),JSON.stringify(views,null,2)+'\n');
    assert(views[0].text && views[0].interactive,'No runnable desktop page');
    console.log('Scoring',record.candidate, JSON.stringify(views));
    const {result,folder} = await evaluate('ctrip',url);
    const evidence = flightScore(await verifyFlightStudy(),result);
    assert.equal(evidence.totals.unrun,0,'Incomplete upstream execution');
    assert.equal(evidence.totals.total,152);
    const report = {...record, ...evidence, node:result.node, finishedAt:new Date().toISOString()};
    await writeFile(join(out,'raw-directory.json'),JSON.stringify(basename(folder))+'\n');
    await writeFile(join(out,'score.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    console.log('Complete',folder, report.totals);
    return report;
  });
}

export async function freeze(home, run, lock) {
  assert(run.specification?.commit && run.planDigest && run.currentStage==='verify');
  const cwd = run.workspace;
  const load = name => execFileSync('git',['show',run.checkpoint+':.appfoundry/'+name],{cwd,maxBuffer:6000000});
  const requirements = JSON.parse(load('requirements.json'));
  assert.equal(requirements.approval.digest,run.specification.digest);
  assert.equal(ruleSummary(requirements.rows).missing,0);
  const productMarkdown = load('PRODUCT.md').toString();
  const brief = JSON.parse(load('brief.json'));
  assert.equal(contentDigest({brief,productMarkdown}),run.specification.materialized);
  const files = snapshot(cwd,run.checkpoint);
  const record = { track:'auto-v'+run.protocolVersion,runId:run.id,protocol:lock.protocol,
    specCommit:run.specification.commit, approval:run.specification.digest, plan:run.planDigest,
    commit:run.checkpoint,candidate:fingerprint(files) };
  const out = await mkdtemp(join(home,'pending-'));
  for (const [name,data] of files) {
    await mkdir(join(out,'site',name,'..'),{recursive:true});
    await writeFile(join(out,'site',name),data,{flag:'wx'});
  }
  for (const file of ['PRODUCT.md','brief.json','acceptance.json','requirements.json','scenarios.json']) {
    await writeFile(join(out,file),load(file));
  }
  await writeFile(join(out,'record.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx'});
  await rename(out,join(home,'candidate'));
  return record;
}
