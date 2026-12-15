import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { openPreviewRecords } from '../lib/preview-records.mjs';
import { preflightWebTasks } from '../lib/stage-checks.mjs';
import { paths } from '../lib/stage-files.mjs';
import { bindTrial, buildTrials, planTrials, readTrials, trialCheck, trialResults } from '../lib/web-trials.mjs';
import { approvalTrial, op } from '../test-support/approval-trial.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-approval-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  return cwd;
}

test('trials enforce the exact record identity, authority, initial route and positive result', () => {
  const { catalog, proposal, plan, task, contract } = approvalTrial();
  const parse = update => bindTrial({ ...proposal, ...update }, plan, catalog);
  const key = update => parse({ record: { ...proposal.record, ...update } });
  const steps = name => [op('click', 'button', name), ...proposal.steps.slice(1)];
  assert.throws(() => key({ target: 'a' }), /first stored/);
  assert.throws(() => key({ nextState: 'pending' }), /actual change/);
  assert.throws(() => key({ nextState: null }), /operation/);
  assert.throws(() => parse({ record: null }), /keyed/);
  assert.throws(() => parse({ steps: steps('Approve ABC') }), /exact chosen/);
  assert.throws(() => parse({ steps: steps('Approve A') }), /exact chosen/);
  assert.throws(() => parse({ steps: [proposal.steps[0], op('absent', 'button', 'Approve B')] }), /positive/);
  assert.throws(() => parse({ steps: [proposal.steps[0], op('absent', 'button', 'Approve B'),
    proposal.steps[1]] }), /positive page observation/);
  assert.throws(() => parse({ route: '//outside.invalid/queue' }), /route/);
  assert.throws(() => parse({ route: '/queue/:id' }), /route/);
  assert.throws(() => buildTrials(plan, catalog, []), /exactly one/);
  assert.throws(() => buildTrials(plan, catalog, [proposal, proposal]), /exactly one/);
  task.actor = 'viewer';
  assert.throws(() => parse({}), /authorized/);
  task.actor = 'editor';
  contract.effects.photo = 'remove';
  assert.equal(key({ nextState: null }).record.target, 'b');
});

test('a shared author cannot silently skip a signed transfer or jump to another actor', () => {
  const { plan, task, proposal, catalog } = approvalTrial();
  plan.tasks.push({ ...task, id: 'deliver', pageIds: ['receipt'] });
  plan.groups[0].taskIds.push('deliver');
  catalog.pages.push({ id: 'receipt', platform: 'web', route: '/receipt/:id' });
  plan.contracts.push({ id: 'deliver-result', pageId: 'receipt' });
  plan.transfers.push({ from: task.id, to: 'deliver', source: 'approve-photo', destination: 'deliver-result' });
  const check = () => bindTrial(proposal, plan, catalog);
  assert.throws(check, /signed transition/);
  proposal.steps.push(op('location', '', '', '/receipt/b', 'receipt'));
  assert.equal(check().steps.at(-1).route, '/receipt/:id');
  plan.tasks[1].actor = 'viewer';
  assert.throws(check, /actor and task/);
});

test('a trial author gets one targeted correction and the worker binds the plan to its actual actor', async t => {
  const cwd = await setup(t);
  const { proposal, plan, catalog, trials } = approvalTrial();
  let calls = 0;
  const callModel = async (pass, { sandbox, imageGeneration, prompt, parseResponse }) => {
    assert.equal(pass, 'web-trial-plan');
    assert.equal(sandbox, 'read-only');
    assert.equal(imageGeneration, false);
    if (++calls === 2) assert.match(prompt, /keyed record challenge/);
    return parseResponse({ trials: [calls === 1 ? { ...proposal, record: null } : proposal] });
  };
  await planTrials({ cwd, plan, catalog, callModel });
  assert.equal(calls, 2);
  assert.deepEqual(await readTrials(cwd, plan, catalog), trials);
  trials.trials[0].actor = 'viewer';
  await writeFile(join(cwd, paths.webTrials), JSON.stringify(trials));
  await assert.rejects(readTrials(cwd, plan, catalog), /Stale/);
  assert.equal(await trialCheck(cwd, ['other']), undefined);
});

test('planning rejects non-executable setup and retries with actions available on both widths', async t => {
  const cwd = await setup(t);
  const { proposal, plan, catalog } = approvalTrial();
  for (const setup of [
    '仅读写环境中的 12 月 16 日首次复盘保存注入一次写入失败。',
    '「舒展片刻」的首次打卡写入返回一次临时错误，其余请求正常处理。',
    'REL-4102 的首次退回请求在抵达服务端前因网络中断而失败。',
    '将本地日期固定为 2026-12-16。',
    '视口设为 360 × 800 CSS 像素并启用减少动态效果。',
    'Force the first save to fail, then allow retry.',
    'Freeze the clock at midnight.',
  ]) {
    let calls = 0;
    const callModel = async (pass, { prompt }) => {
      assert.match(prompt, /consistent initial dataset/);
      assert.match(prompt, /only the product defaults/);
      if (++calls === 2) assert.match(prompt, /needs portable initial data/);
      return { trials: [{ ...proposal, setup: calls === 1 ? setup : 'Two batches with a fixed expiry date.' }] };
    };
    const planned = await planTrials({ cwd, plan, catalog, callModel });
    assert.equal(calls, 2);
    assert.equal(planned.trials[0].setup, 'Two batches with a fixed expiry date.');
    assert.equal(bindTrial({ ...proposal, setup }, plan, catalog).setup, setup);
  }
  await assert.rejects(planTrials({ cwd, plan, catalog, callModel: async () =>
    ({ trials: [{ ...proposal, setup: 'Inject a network timeout.' }] }) }), /portable initial data/);
});

test('schema errors can be corrected without inventing a signed entity for an unsigned task', async t => {
  const cwd = await setup(t);
  const { proposal, plan, catalog } = approvalTrial();
  plan.contracts = [];
  plan.tasks[0].featureIds = [];
  let calls = 0;
  const result = await planTrials({ cwd, plan, catalog, callModel: async (_, { parseResponse, prompt }) => {
    assert.match(prompt, /"keyed":\{"approve":\[\]\}/);
    assert.match(prompt, /empty use record:null/);
    if (++calls === 2) assert.match(prompt, /Invalid trial at trials.0.locale/);
    return parseResponse({ trials: [{ ...proposal, record: null, locale: calls === 1 ? 'unknown' : 'en' }] });
  } });
  assert.equal(calls, 2);
  assert.equal(result.trials[0].record, null);
});

test('SQLite rejects unauthorized, invalid, repeated and stale operations without changing other revisions', t => {
  const { trial, contract } = approvalTrial();
  const store = openPreviewRecords(trial.record, contract);
  t.after(store.close);
  const update = { key: 'b', version: 1, state: 'approved' };
  const write = data => store.request('editor', data);
  assert.deepEqual(store.request('viewer'), { status: 403 });
  assert.deepEqual(store.request('viewer', update), { status: 403 });
  assert.equal(write({ ...update, version: '1' }).status, 400);
  assert.equal(write({ ...update, state: null }).status, 400);
  assert.equal(write({ ...update, key: 'other' }).status, 409);
  assert.equal(write(update).status, 200);
  assert.equal(write(update).status, 409);
  assert.deepEqual(store.writes, ['b']);
  assert.deepEqual(store.readRecords().map(r => [r.key, r.version, r.state]), [['a', 1, 'pending'], ['b', 2, 'approved']]);
  const removing = openPreviewRecords(trial.record, { ...contract, effects: { photo: 'remove' } });
  t.after(removing.close);
  assert.equal(removing.request('editor', update).status, 400);
  assert.equal(removing.request('editor', { ...update, state: null }).status, 200);
  assert.deepEqual(removing.readRecords().map(row => row.key), ['a']);
});

const driver = `
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from ${JSON.stringify(import.meta.resolve('playwright'))};
const browser = await chromium.launch();
const reused = process.env.MISTAKE === 'reuse' && await browser.newContext();
export const shutdown = () => browser.close();
export async function openTrial(input) {
  if (process.env.MISTAKE === 'session') throw Object.assign(Error('secret'), {step: 88, phase: 'secret'});
  const {actor, viewport, route, records} = input;
  assert.equal(actor, 'editor');
  assert.deepEqual(Object.keys(input).sort(), ['actor','feature','id','locale','records','route','setup','viewport']);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE items (key TEXT PRIMARY KEY, label TEXT, state TEXT)');
  for(const {key,label,state} of records) db.prepare('INSERT INTO items VALUES(?,?,?)').run(key,label,state);
  const all = () => db.prepare('SELECT * FROM items ORDER BY rowid').all();
  const page = reused ? await reused.newPage() : await browser.newPage({ viewport });
  if (reused) await page.setViewportSize(viewport);
  const origin = 'https://studio.invalid';
  await page.route(origin + '/**', async handler => {
    const req = handler.request();
    if(req.method() === 'POST') {
      db.prepare("UPDATE items SET state='approved' WHERE key=?").run(req.postData());
      return handler.fulfill({json:all()});
    }
    return handler.fulfill({contentType:'text/html',body:'<main></main><output aria-label="Pending"></output><script>' +
      'const items=' + JSON.stringify(all()) + ';' +
      'const count = rows => document.querySelector("output").textContent = rows.filter(row=>row.state==="pending").length;' +
      'count(' + (process.env.MISTAKE === 'unchanged' ? 'items.slice(1)' : 'items') + ');' +
      (process.env.MISTAKE === 'late' ? 'setTimeout(()=>{count(items.slice(1));' : '') +
      'items.slice().reverse().forEach((row,index)=>{' +
      'const button=document.createElement("button");button.textContent="Approve "+row.label;' +
      'button.onclick=async()=>{const res=await fetch("/save",{method:"POST",body:' +
      (process.env.MISTAKE === 'index' ? 'items[index].key' :
        process.env.MISTAKE === 'last' ? 'items.at(-1).key' : 'row.key') + '}); count(await res.json())};' +
      'document.querySelector("main").append(button);' +
      (process.env.MISTAKE === 'ambiguous' ? 'button.after(button.cloneNode(true));' : '') +
      '});' + (process.env.MISTAKE === 'late' ? '},200);' : '') + '</script>'});
  });
  await page.goto(origin + route);
  return {page,readRecords:all,close:async()=>{db.close();await page.close();
    if(process.env.MISTAKE === 'cleanup') throw Error('secret')}};
}
`;

test('targeted preflight performs a locked build and isolated replay without issuing a verification verdict',
  { skip: chromiumUnavailable }, async t => {
    const cwd = await setup(t);
    const previous = process.env.APPFOUNDRY_CHECK_RUNNER;
    process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
    t.after(() => {
      if (previous === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER;
      else process.env.APPFOUNDRY_CHECK_RUNNER = previous;
    });
    const { trials, catalog, task } = approvalTrial();
    const put = async (path, data) => {
      await mkdir(dirname(join(cwd, path)), { recursive: true });
      await writeFile(join(cwd, path), typeof data === 'string' ? data : JSON.stringify(data));
    };
    const run = { mode: 'new', platforms: ['web'], protocolVersion: 33 };
    const files = [paths.featureProbe, paths.webTrialRunner];
    for (const file of files) await copyFile(new URL('../lib/' + file.split('/').at(-1), import.meta.url), join(cwd, file));
    const adapter = 'tests/appfoundry/web-e2e.mjs';
    await put(adapter, driver);
    trials.trials.push({ ...trials.trials[0], id: 'another', actor: 'another' });
    await put(paths.webTrials, trials);
    await put(paths.product, task.goal);
    await put(paths.brief, { version: 1, audiences: [{ id: task.actor, name: 'Editor', needs: [task.goal] }],
      flows: [{ id: task.id, platform: 'web', audienceId: task.actor, trigger: task.entry, steps: task.steps,
        success: task.goal, edgeCases: ['Already approved'] }] });
    Object.assign(catalog.pages[0], { states: ['default'],
      regions: [{ id: 'queue', question: 'Which revision?', shows: ['photo'], actions: ['approve'] }],
      transitions: [{ id: 'approve-photo', kind: 'local', trigger: 'Approve', region: 'queue', preserve: [],
        interrupt: 'Reject stale versions', reduced: 'Immediate', pattern: 'none', reason: 'Immediate feedback' }] });
    await put(paths.pages, catalog);
    const visualSnapshots = ['zh', 'en'].flatMap(locale => ['desktop', 'narrow'].map(viewport =>
      ({ locale, viewport, pageId: 'queue', path: 'test-results/appfoundry/' + locale + '-' + viewport + '.png' })));
    await put(paths.checks, { version: 1, install: [{ cwd: '.', manager: 'npm' }],
      checks: ['lint', 'typecheck', 'build', 'web-e2e'].map(kind => ({ id: kind, script: kind, kind, cwd: '.',
        ...(kind === 'lint' && { ruleFiles: ['build.mjs'] }),
        ...(kind === 'web-e2e' && { flowIds: [task.id], testFiles: [adapter], visualSnapshots }) })) });
    const pkg = { name: 'isolated-task', version: '1.0.0' };
    await put('package.json', { ...pkg, scripts: { build: 'node build.mjs', 'web-e2e': 'node --test',
      lint: 'eslint .', typecheck: 'tsc --noEmit' } });
    await put('package-lock.json', { ...pkg, lockfileVersion: 3, packages: { '': pkg } });
    await put('build.mjs', 'import {copyFile} from "node:fs/promises";await copyFile(".appfoundry/PRODUCT.md","built.txt")');
    await put(paths.verification, 'prior report');
    const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
      '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args], { cwd });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'Initial fixture');
    const commands = [];
    const options = { cwd, run, onEvent: ({ message }) => commands.push(message),
      async openHostServices({ cwd: temporary }) {
        assert.notEqual(temporary, cwd);
        assert.equal(await readFile(join(temporary, 'built.txt'), 'utf8'), task.goal);
        return { env: {}, async close() {} };
      } };
    const result = await preflightWebTasks(options, [task.id]);
    assert.equal(result.complete, true, JSON.stringify(result.failures));
    assert.equal(result.passed, undefined);
    assert.deepEqual(result.tasks.map(row => row.id), [task.id, task.id]);
    assert.equal(await readFile(join(cwd, paths.verification), 'utf8'), 'prior report');
    await assert.rejects(readFile(join(cwd, 'built.txt')), { code: 'ENOENT' });
    assert.equal(commands.filter(line => line.startsWith('开始 ')).length, 3);
    await assert.rejects(preflightWebTasks(options, ['unknown']), /Unknown Web repair task/);
  });

test('frozen runner detects the wrong stored row despite identical clicks and pending counts on both widths',
  { skip: chromiumUnavailable }, async t => {
    const cwd = await setup(t);
    const { trials } = approvalTrial();
    await writeFile(join(cwd, paths.webTrials), JSON.stringify(trials));
    for (const file of [paths.featureProbe, paths.webTrialRunner]) {
      await copyFile(new URL('../lib/' + file.split('/').at(-1), import.meta.url), join(cwd, file));
    }
    const adapter = join(cwd, 'tests/appfoundry/web-e2e.mjs');
    await mkdir(dirname(adapter), { recursive: true });
    await writeFile(adapter, driver);
    const execute = async mistake => {
      const spec = await trialCheck(cwd);
      const command = promisify(execFile)(process.execPath, spec.args, { cwd, env: { ...process.env, MISTAKE: mistake } });
      if (mistake) await assert.rejects(command, error => error.code === 1);
      else await command;
      return { coverage: spec.coverage, rows: await trialResults(cwd, spec.coverage) };
    };
    const { rows, coverage } = await execute('');
    assert.deepEqual(rows.map(r => [r.width, r.passed, r.records, r.reordered]), [[1440,true,true,true],[390,true,true,true]]);
    assert.deepEqual((await execute('last')).rows, [1440, 390].map(width =>
      ({ id: 'approve', width, passed: false, phase: 'records', reordered: true })));
    for (const [mistake, phase] of [
      ['index','records'], ['unchanged','initial'], ['late','initial'], ['session','session'], ['cleanup','cleanup'],
    ]) {
      const failed = await execute(mistake);
      assert.deepEqual(failed.rows, [1440, 390].map(width => ({ id: 'approve', passed: false, width, phase })));
      assert.doesNotMatch(await readFile(join(cwd, failed.coverage.path), 'utf8'), /secret|pending|editor/);
    }
    assert.deepEqual((await execute('ambiguous')).rows, [1440, 390].map(width =>
      ({ id: 'approve', passed: false, width, phase: 'operation', step: 1 })));
    assert.deepEqual((await execute('reuse')).rows, [
      { id: 'approve', passed: false, width: 1440, phase: 'session', reordered: true },
      { id: 'approve', passed: false, width: 390, phase: 'session' },
    ]);
    const path = join(cwd, coverage.path);
    const data = JSON.parse(await readFile(path));
    assert.doesNotMatch(JSON.stringify(data), /pending|approve-photo|secret|editor/);
    for (const stop of [{ phase: 'secret' }, { phase: 'records', step: 3 }, { phase: 'operation', step: 3 },
      { phase: 'operation', step: -1 }, { phase: 'operation' }]) {
      const failed = { id: 'approve', passed: false, width: 1440, ...stop };
      await writeFile(path, JSON.stringify({ ...data, observations: [failed, data.observations[1]] }));
      await assert.rejects(trialResults(cwd, coverage), /Invalid trial failure/);
    }
    for (const [patch, pattern] of [[{ digest: 'old' }, /Stale/], [{ token: 'old' }, /Stale/],
      [{ observations: data.observations.slice(0, 1) }, /Missing/],
      [{ observations: data.observations.concat(data.observations) }, /duplicate/],
      [{ observations: [{ ...data.observations[0], reordered: undefined }] }, /Incomplete/],
      [{ observations: [{ ...data.observations[0], reordered: 1 }] }, /Invalid record replay/],
      [{ observations: [{ ...data.observations[0], steps: 1 }] }, /Incomplete/]]) {
      await writeFile(path, JSON.stringify({ ...data, ...patch }));
      await assert.rejects(trialResults(cwd, coverage), pattern);
    }
  });
