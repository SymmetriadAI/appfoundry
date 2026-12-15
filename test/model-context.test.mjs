import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { authorSession, beginTurn, turnUsage } from '../lib/codex-session.mjs';
import { invokeCodex } from '../lib/codex.mjs';
import { galleryMetrics } from '../lib/gallery-metrics.mjs';
import { tokenTotals, usageMessage } from '../lib/model-usage.mjs';
import { stagePrompt } from '../lib/stage-prompts.mjs';

test('cache totals are input-weighted, preserve unknowns and exclude image counts', () => {
  const usage = [
    { stage: 'design', input_tokens: 900, cached_input_tokens: 800, output_tokens: 10 },
    { stage: 'design', input_tokens: 100, cached_input_tokens: 0, output_tokens: 7 },
    { stage: 'design', images: 1 },
    { stage: 'screens', input_tokens: 600, cached_input_tokens: 0, output_tokens: 4 },
  ];
  const result = galleryMetrics({ usage, calls: [{}, {}, {}], attempts: [] });
  assert.equal(result.cache.cache_hit_rate, 0.5);
  assert.equal(result.cache.uncached_input_tokens, 800);
  assert.equal(result.usageByStage.design.cache_hit_rate, 0.8);
  assert.equal(result.usageByStage.screens.cache_hit_rate, 0);
  assert.equal(tokenTotals([{ input_tokens: 5 }]).uncached_input_tokens, null);
  assert.equal(tokenTotals([{ input_tokens: 2, cached_input_tokens: 3 }]).cache_hit_rate, null);
  assert.equal(tokenTotals([{ input_tokens: 0, cached_input_tokens: 0 }]).cache_hit_rate, null);
  assert.match(usageMessage(usage[0]), /88\.9%/);
  assert(!usageMessage({ ...usage[0], prompt: 'confidential' }).includes('confidential'));
});

test('stage prompts preserve structured values and keep reusable contracts ahead of changing data', () => {
  const run = { mode: 'new', platforms: ['web'], protocolVersion: 23, title: 'First', idea: 'line\nbreak' };
  const metadata = { localInputs: { a: '  indented' }, moduleHandoff: 'Frozen guidance', scenarioAdapters: ['stable'] };
  const a = stagePrompt('integration', run, metadata);
  const b = stagePrompt('integration', { ...run, title: 'Second' }, { ...metadata, validationFailure: 'bad' });
  const end = a.indexOf('"First"');
  assert(end > a.indexOf('Frozen guidance') && a.includes('Frozen guidance'));
  assert.equal(a.slice(0, end), b.slice(0, end));
  const request = a.split('\nRequest data:\n')[1].trim();
  assert.equal(request, JSON.stringify(JSON.parse(request)));
  assert.deepEqual(JSON.parse(request).localInputs, metadata.localInputs);
  assert.equal(JSON.parse(request).idea, run.idea);
});

async function cliFixture(t, body) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-model-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = join(cwd, 'cli');
  await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0,'utf8');
const emit = row => console.log(JSON.stringify(row));
const reply = data => fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(data));
${body}`, { mode: 0o700 });
  return { cwd, cli, parseResponse: data => data, prompt: 'inline' };
}

test('slim profiles preserve workspace permissions, local guidance and image tasks', { skip: process.platform === 'win32' }, async t => {
  const options = await cliFixture(t, `reply({args,prompt});`);
  const before = process.env.APPFOUNDRY_CODEX_CONTEXT;
  t.after(() => {
    if (before === undefined) delete process.env.APPFOUNDRY_CODEX_CONTEXT;
    else process.env.APPFOUNDRY_CODEX_CONTEXT = before;
  });
  delete process.env.APPFOUNDRY_CODEX_CONTEXT;
  const stage = await invokeCodex({ ...options, prompt: 'Static\nRequest data:\n{}', designLibrary: {} });
  assert(stage.prompt.startsWith('Static'));
  assert(stage.prompt.includes('Query command:'));
  assert.deepEqual(JSON.parse(stage.prompt.split('\nRequest data:\n')[1]), {});
  assert(stage.args.includes('skills.include_instructions=false'));
  assert(stage.args.includes('workspace-write') && !stage.args.includes('shell_tool'));
  assert(stage.args.includes('--ignore-user-config') && stage.args.includes('approval_policy="never"'));
  const text = await invokeCodex({ ...options, sandbox: 'read-only', textOnly: true });
  assert(text.args.includes('read-only') && text.args.includes('shell_tool'));
  await assert.rejects(invokeCodex({ ...options, textOnly: true }), /Text-only/);
  const art = await invokeCodex({ ...options, imageGeneration: true });
  assert.equal(art.args[art.args.indexOf('image_generation') - 1], '--enable');
  process.env.APPFOUNDRY_CODEX_CONTEXT = 'full';
  const full = await invokeCodex(options);
  assert(!full.args.includes('skills.include_instructions=false'));
});

const native = { skip: process.platform === 'win32' };

async function sessionFixture(t) {
  const original = process.env.APPFOUNDRY_CODEX_SESSION;
  delete process.env.APPFOUNDRY_CODEX_SESSION;
  t.after(() => {
    if (original === undefined) delete process.env.APPFOUNDRY_CODEX_SESSION;
    else process.env.APPFOUNDRY_CODEX_SESSION = original;
  });
  const options = await cliFixture(t, `
const id = '12345678-1234-1234-1234-123456789abc';
const resumed = args.includes('resume');
if (resumed && prompt === 'expired') {
  console.error('Session not found');
  process.exit(1);
}
emit({type:'thread.started',thread_id:prompt === 'wrong' ? 'another-thread' : id});
if (prompt === 'failed') {
  console.error('Session not found');
  process.exit(1);
}
emit({type:'turn.completed',usage:resumed
  ? {input_tokens:23217,cached_input_tokens:11392,output_tokens:38}
  : {input_tokens:11595,cached_input_tokens:0,output_tokens:15}});
reply({args,prompt,resumed});`);
  return { ...options, stage: 'integration', run: { id: 'trial' }, session: authorSession() };
}

test('only the original author resumes with the correction and per-turn usage', native, async t => {
  const usage = [];
  const initial = await sessionFixture(t);
  const options = { ...initial, onModelUsage: u => usage.push(u) };
  const first = await invokeCodex(options);
  const second = await invokeCodex({ ...options, prompt: 'entire original request plus fix', followUp: 'fix' });
  assert(!first.resumed && !first.args.includes('--ephemeral'));
  assert(second.resumed && !second.args.includes('--last'));
  assert.equal(second.args[second.args.indexOf('resume') + 1], '12345678-1234-1234-1234-123456789abc');
  assert.equal(second.prompt, 'fix');
  assert.equal(second.args[second.args.indexOf('--sandbox') + 1], 'workspace-write');
  assert(second.args.includes('--output-schema') && second.args.includes('--ignore-user-config'));
  assert.deepEqual(usage.map(u => u.session), ['new', 'resumed']);
  assert.equal(usage[1].promptBytes, 3);
  assert(usage[1].fullPromptBytes > 3);
  assert(!JSON.stringify(usage).includes('12345678'));
  assert.equal(usage[1].input_tokens, 11622);
  assert.equal(usage[1].cached_input_tokens, 11392);
  assert.equal(usage[1].output_tokens, 23);
  assert.equal(turnUsage({ input_tokens: 2 }, { input_tokens: 100 }).input_tokens, undefined);
});

test('scope, schema, permissions, input images and concurrent work isolate threads', native, async t => {
  const o = await sessionFixture(t);
  const handle = authorSession();
  const lease = await beginTurn(handle, { cwd: o.cwd }, []);
  await assert.rejects(beginTurn(handle, { cwd: o.cwd }, []), /Concurrent/);
  lease.release();
  const image = join(o.cwd, 'source.png');
  await writeFile(image, 'first');
  const next = { ...o, images: [image], followUp: 'delta' };
  await invokeCodex(next);
  assert(!(await invokeCodex(next)).args.includes('--image'));
  await writeFile(image, 'changed');
  assert((await invokeCodex(next)).args.includes('--image'));
  for (const change of [{ session: authorSession() }, { stage: 'frontend' }, { run: { id: 'other' } },
    { cwd: tmpdir() }, { sandbox: 'read-only' }, { responseSchema: { type: 'number' } },
    { model: { model: 'different' } }, { imageGeneration: true }]) {
    await invokeCodex(o);
    const call = await invokeCodex({ ...o, followUp: 'delta', ...change });
    assert(!call.resumed);
    assert.equal(call.prompt, o.prompt);
  }
  await invokeCodex(o);
  process.env.APPFOUNDRY_CODEX_SESSION = 'off';
  const call = await invokeCodex({ ...o, followUp: 'delta' });
  assert(!call.resumed && call.args.includes('--ephemeral'));
});

test('missing threads fall back before work only and failed attempts invalidate session state', native, async t => {
  const o = await sessionFixture(t);
  await invokeCodex(o);
  const fallback = await invokeCodex({ ...o, followUp: 'expired' });
  assert.equal(fallback.prompt, o.prompt);
  assert(fallback.args.includes('--ephemeral'));
  await invokeCodex(o);
  await assert.rejects(invokeCodex({ ...o, followUp: 'failed' }), /Codex CLI failed/);
  assert(!(await invokeCodex({ ...o, followUp: 'delta' })).resumed);
  await assert.rejects(invokeCodex({ ...o, followUp: 'wrong' }), /Unexpected Codex thread/);
  assert(!(await invokeCodex({ ...o, followUp: 'delta' })).resumed);
});
