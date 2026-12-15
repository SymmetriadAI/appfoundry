// Process only the upstream runner's trace events, after scoring. Individual
// archives can exceed the command buffer when a locator retries many times.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { basename, dirname, join, resolve } from 'node:path';

export async function lastStep(input) {
  const lines = createInterface({input,crlfDelay:Infinity});
  let last = 'unavailable';
  for await (const line of lines) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    const frame = event.stack?.[0];
    if (event.type==='before' && frame?.file?.includes('/ctrip/tests/') && !event.title?.startsWith('Fixture')) {
      last = basename(frame.file)+':'+frame.line;
    }
  }
  return last;
}

async function readTrace(folder,attachment) {
  if (!attachment) return 'unavailable';
  const archive = resolve(attachment.path);
  assert.equal(dirname(dirname(archive)),join(folder,'evidence-ctrip'));
  assert.equal(basename(archive),'trace.zip');
  const child = spawn('unzip',['-p',archive,'test.trace'],{stdio:['ignore','pipe','ignore']});
  try {
    const [location,[code]] = await Promise.all([lastStep(child.stdout),once(child,'close')]);
    assert.equal(code,0,'Cannot read '+archive);
    return location;
  } finally {
    if (child.exitCode===null) child.kill();
  }
}

export async function collectStops(folder,study,report,cases) {
  const unpack = s=>[...s.specs,...(s.suites??[]).flatMap(unpack)];
  const specs = new Map(report.suites.flatMap(unpack).map(s=>[s.title,s]));
  const locations = new Map();
  for (const row of cases) {
    if (!['failed','timedOut'].includes(row.status)) continue;
    const [attempt] = specs.get(row.title).tests[0].results;
    const location = await readTrace(folder,attempt.attachments.find(a=>a.name==='trace'));
    if (!locations.has(location)) locations.set(location,[]);
    locations.get(location).push(row.id);
  }
  const stops = [...locations].map(([location,ids])=>({location,count:ids.length,ids})).sort((a,b)=>b.count-a.count);
  return { protocol:study.hash, revision:study.revision,
    method:'Last upstream test step started before teardown, excluding fixture events', stops };
}
