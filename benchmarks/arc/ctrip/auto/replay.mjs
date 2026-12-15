// Re-run a frozen candidate without asking a model to regenerate anything.
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { fingerprint, readSite, serve, score } from './score.mjs';

const [action='preview',directory] = process.argv.slice(2);
assert(['preview','score'].includes(action),'Use preview or score');
const root = resolve(directory ?? 'test-results/arc-auto/candidate');
const record = JSON.parse(await readFile(join(root,'record.json')));
const files = await readSite(join(root,'site'));
assert.equal(fingerprint(files),record.candidate,'The site differs from the recorded source');
if (action === 'preview') {
  await serve(files, async url => {
    console.log('Local preview',url);
    await new Promise(resolve=>{
      process.once('SIGINT',resolve);
      process.once('SIGTERM',resolve);
    });
  });
} else {
  const parent = resolve('test-results/arc-runs');
  await mkdir(parent,{recursive:true});
  const out = await mkdtemp(join(parent,'flight-replay-'));
  console.log(out);
  const result = await score(files,out,{...record,track:'replay-'+record.track});
  console.table(result.groups);
}
