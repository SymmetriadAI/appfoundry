import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { invokeCodex } from '../lib/codex.mjs';

test('workspace routing retries are bounded, opt-in and stop once a thread starts',
  { skip: process.platform === 'win32' }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'af-routing-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const cli = join(cwd, 'cli');
    await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
fs.appendFileSync(prompt, 'x');
if (prompt.startsWith('started')) console.log(JSON.stringify({type:'thread.started',thread_id:'one'}));
if (['retry', 'failed'].includes(prompt) && fs.statSync(prompt).size === 3) {
  fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1],
    JSON.stringify({summary:'finished',questions:[]}));
} else {
  console.error(prompt === 'other' ? 'another failure' : 'workspace routing discovery ' +
    (prompt.endsWith('failed') ? 'failed' : 'timed out'));
  process.exitCode = 1;
}`, { mode: 0o700 });
    const count = async file => (await readFile(join(cwd, file))).length;
    const events = [];
    const call = prompt => invokeCodex({ cli, cwd, prompt, retryRouting: prompt !== 'disabled',
      onEvent: event => events.push(event.type) });
    assert.equal((await call('retry')).summary, 'finished');
    assert.equal(await count('retry'), 3);
    assert.equal(events.filter(type => type === 'model-retry').length, 2);
    assert.equal((await call('failed')).summary, 'finished');
    assert.equal(await count('failed'), 3);
    for (const name of ['disabled', 'other', 'started', 'started-failed', 'exhausted']) {
      await assert.rejects(call(name), /Codex CLI failed/);
      assert.equal(await count(name), name === 'exhausted' ? 3 : 1);
    }
  });
