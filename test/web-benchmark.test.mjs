import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createCheckRunner } from '../lib/check-runner.mjs';
import { BENCHMARK_CASES } from '../lib/landing-eval.mjs';
import { verificationEnvironment } from '../lib/stage-checks.mjs';
import { benchmarkRequest, capturesFor, runWebTask, benchmarkGroups } from '../lib/web-benchmark.mjs';
import { compareGroups, decodeScores, publishReport, summarize } from '../lib/web-eval-report.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

test('matrix schedules exactly the requested runs without invoking models and freezes identical briefs', () => {
  for (const item of Object.values(BENCHMARK_CASES)) {
    const requests = benchmarkGroups.map(name => benchmarkRequest(item, name));
    for (const request of requests) assert.deepEqual(request.spec, requests[0].spec);
    assert.match(requests[0].spec.productMarkdown, /eval-server.mjs/);
    assert.deepEqual(benchmarkRequest(item, 'no-library'), benchmarkRequest(item, 'relaxed'));
  }
  const dry = (...args) => JSON.parse(execFileSync(process.execPath, ['bin/eval-web.mjs', '--dry-run', ...args]));
  assert.equal(dry().length, Object.keys(BENCHMARK_CASES).length);
  assert.ok(dry().every(item => item.workflow === 'relaxed'));
  const pilot = dry('--case', 'pilot', '--repeat', '2');
  assert.equal(pilot.length, 4);
  assert.equal(new Set(pilot.map(item => item.folder)).size, 4);
  const pair = dry('--case', 'pilot', '--compare-library', '--repeat', '2');
  assert.deepEqual(pair.map(item => item.workflow), [
    'relaxed', 'no-library', 'no-library', 'relaxed',
    'no-library', 'relaxed', 'relaxed', 'no-library',
  ]);
  assert.equal(new Set(pair.map(item => item.folder)).size, 8);
  assert.deepEqual(dry('--case', 'all'), dry());
});

const results = benchmarkGroups.map((workflow, index) => ({
  workflow, caseId: 'habit-journal-app', round: 1, specDigest: 'same', acceptanceMs: 25, deliveryMs: 30,
  runner: 'host', status: 'completed', captureDir: 'captures', runId: 'private-' + index,
}));

test('reports retain failures, missing and timed out trials and reject unmatched comparisons', () => {
  const a = results[0];
  const [row] = summarize([a, { ...a, deliveryMs: 10 }, { ...a, status: 'timeout', deliveryMs: null },
    { ...a, status: 'failed', deliveryMs: null, infrastructure: true }]);
  assert.deepEqual(row.deliveryMs, { n: 2, median: 20, min: 10, max: 30 });
  assert.deepEqual([row.total, row.completed, row.timeouts, row.failures, row.environmentBlocks], [4, 2, 1, 1, 1]);
  for (const change of [{ runner: 'docker' }, { specDigest: 'different' }, { baseTree: 'different' },
    { status: 'failed' }, { captureDir: null }, { workflow: 'other' }, { round: 2 }]) {
    const report = compareGroups([{ ...a, ...change }, ...results.slice(1)], benchmarkGroups);
    assert.equal(report.eligible.length, 0);
    assert.ok(report.excluded.length);
  }
});

test('library comparison counts matched task and round outcomes, independently of blind order', () => {
  const key = {
    a: { caseId: 'habit-journal-app', round: 1, workflow: 'no-library' },
    b: { caseId: 'habit-journal-app', round: 2, workflow: 'relaxed' },
    c: { caseId: 'habit-journal-app', round: 1, workflow: 'relaxed' },
    d: { caseId: 'habit-journal-app', round: 2, workflow: 'no-library' },
  };
  const scores = {
    a: { ratings: [4, 3, 3, 4, 5], reason: '入口醒目' },
    b: { ratings: [3, 3, 3, 4, 5], reason: '层级偏弱' },
    c: { ratings: [5, 2, 3, 4, 5], reason: '交互反馈清晰' },
    d: { ratings: [3, 4, 3, 4, 5], reason: '品牌清晰' },
  };
  const { libraryComparison, byWorkflow } = decodeScores({ id: 'pair', key }, { id: 'pair', scores });
  assert.deepEqual(libraryComparison[0], { axis: '信息层级', pairs: 2, withLibraryWins: 1, ties: 1, withoutLibraryWins: 0 });
  assert.equal(libraryComparison[1].withoutLibraryWins, 2);
  assert.equal(libraryComparison[2].ties, 2);
  assert.equal(byWorkflow['no-library'][0].median, 3.5);
});

const pages = {
  'appfoundry-devtool': `<a href="#setup" data-testid="setup-link"></a>
    <p data-testid="gallery-review" id="review"></p><p data-testid="gallery-example" id="example"></p>
    <script>const cn=document.documentElement.lang==='zh';
    review.textContent=cn?'14 项通过，仍有 8 项阻塞，包括 Supabase Storage 未验证。':'14 passed, 8 blockers including missing Supabase Storage evidence.';
    example.textContent=cn?'移除成员后用旧链接查看原图。':'Open the original photo link after removing the member.';</script>
    <button data-testid="lang-en" onclick="localStorage.lang='en';location.reload()">English</button>
    <button data-testid="lang-zh" onclick="localStorage.lang='zh';location.reload()">中文</button>
    <section data-testid="setup" id="setup"><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${BENCHMARK_CASES['appfoundry-devtool'].quickstartCommands.join('\n')}</pre>
    <button data-testid="copy-start" onclick="navigator.clipboard.writeText('npm start')">Copy</button></section>
    <script>document.querySelector('a').textContent=document.documentElement.lang==='zh'?'启动':'Start'</script>`,
  'pulse-saas': `<button data-testid="book-demo" onclick="booking.hidden=false">Demo</button>
    <section hidden id="booking"><input data-testid="email" id="mail">
    <button data-testid="submit" onclick="err.hidden=mail.value.includes('@');ok.hidden=!err.hidden">Send</button>
    <p data-testid="email-error" id="err" hidden>Invalid</p><p id="ok" data-testid="success" hidden>Booked</p></section>`,
  'solstice-roasters': `<button data-testid="roast-light" onclick="this.ariaPressed=true">Light</button>
    <button data-testid="customize" onclick="box.hidden=false">Choose</button>
    <div id="box" hidden><p data-testid="preference">Light roast</p><p data-testid="delivery">Every two weeks</p></div>`,
  'ops-approval-workbench': `<p id="count" data-testid="pending-count">2</p>
    <button data-testid="pending-release" onclick="detail.hidden=false">Release</button>
    <div id="detail" hidden><p data-testid="decision" id="decision">Pending</p><p data-testid="audit" id="audit">Created</p>
    <button data-testid="approve" onclick="yes.hidden=false">Approve</button>
    <button id="yes" hidden data-testid="confirm" onclick="count.textContent=1;decision.textContent='Approved';audit.textContent+=' Approved'">Confirm</button></div>`,
  'habit-journal-app': `<input data-testid="habit" type="checkbox" id="habit" onchange="localStorage.done=1;week.textContent='1/7'">
    <p data-testid="week" id="week">0/7</p>
    <button data-testid="reflect" onclick="note.hidden=false">Reflect</button><textarea data-testid="note" id="note" hidden></textarea>
    <button data-testid="save" onclick="localStorage.note=note.value;saved.hidden=false">Save</button>
    <p id="saved" data-testid="saved" hidden>Saved</p>
    <script>if(localStorage.done){habit.checked=true;week.textContent='1/7';note.value=localStorage.note}</script>`,
};

async function setup(t, html) {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-benchmark-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const body = '<!doctype html><meta charset="utf-8"><script>document.documentElement.lang=localStorage.lang||navigator.language.split("-")[0]</script>' + html;
  await writeFile(join(cwd, 'eval-server.mjs'), `
    import {createServer} from 'node:http';
    const server=createServer((request,response)=>{ response.setHeader('Content-Type','text/html'); response.end(${JSON.stringify(body)}); });
    server.listen(0,'127.0.0.1',()=>process.send(server.address().port));`);
  const old = process.env.APPFOUNDRY_CHECK_RUNNER;
  process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
  try {
    const runner = await createCheckRunner({ cwd, env: verificationEnvironment(), run: { platforms: ['web'] } });
    return { cwd, runner, output: join(cwd, 'captures') };
  } finally {
    if (old === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER;
    else process.env.APPFOUNDRY_CHECK_RUNNER = old;
  }
}

for (const [id, html] of Object.entries(pages)) {
  test('independent Chromium task and capture matrix: ' + id, { skip: chromiumUnavailable }, async t => {
    const options = await setup(t, html);
    const result = await runWebTask({ ...options, item: BENCHMARK_CASES[id] });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual((await readdir(options.output)).sort(), capturesFor(id).map(row => row.name).sort());
    if (id !== 'habit-journal-app') return;
    const report = await publishReport(options.cwd, results, benchmarkGroups);
    const index = join(report, 'blind/index.html');
    assert.doesNotMatch(await readFile(index, 'utf8'), /private-|standard|relaxed|direct/);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(pathToFileURL(index).href);
    assert.equal(await page.locator('article').count(), 2);
    await page.locator('#frames').selectOption('narrow-en-finish.png');
    await page.locator('img').evaluateAll(images => Promise.all(images.map(img => img.decode())));
    await page.locator('#save').click();
    assert.match(await page.locator('#message').innerText(), /完成/);
    for (const select of await page.locator('article select').all()) await select.selectOption('4');
    for (const note of await page.locator('textarea').all()) await note.fill('窄屏仍可见明确的周进度');
    const download = page.waitForEvent('download', { timeout: 5000 });
    await page.locator('#save').click();
    const key = JSON.parse(await readFile(join(report, 'key.json')));
    const scores = JSON.parse(await readFile(await (await download).path()));
    const decoded = decodeScores(key, scores);
    assert.equal(decoded.results.length, 2);
    assert.equal(decoded.byWorkflow.relaxed[2].median, 4);
    assert.equal(decoded.libraryComparison[0].pairs, 1);
    assert.throws(() => decodeScores(key, { ...scores, id: 'other-report' }));
    Object.values(scores.scores)[0].ratings[0] = 6;
    assert.throws(() => decodeScores(key, scores));
    const groups = ['relaxed', 'no-library'];
    const comparison = await publishReport(options.cwd, groups.map((workflow, i) => ({ ...results[i], workflow })), groups);
    const pairIndex = join(comparison, 'blind/index.html');
    assert.doesNotMatch(await readFile(pairIndex, 'utf8'), /private-|direct|no-library/);
    await page.goto(pathToFileURL(pairIndex).href);
    assert.equal(await page.locator('article').count(), 2);
  });
}

test('external task rejects an incorrect approval count despite a success message', { skip: chromiumUnavailable }, async t => {
  const id = 'ops-approval-workbench';
  const options = await setup(t, pages[id].replace('count.textContent=1', 'count.textContent=3'));
  const result = await runWebTask({ ...options, item: BENCHMARK_CASES[id] });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /3 !== 1/);
  assert.deepEqual(await readdir(options.cwd), ['eval-server.mjs']);
});

test('batch CLI records failed generation, usage and recovery without censoring the failed trial', {
  skip: chromiumUnavailable || process.platform === 'win32',
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'appfoundry-eval-failure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = join(root, 'failure-cli');
  await writeFile(cli, `#!/usr/bin/env node
    const prompt = require('node:fs').readFileSync(0, 'utf8');
    require('node:assert')(prompt.length > 0);
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'image_generation' } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 425, output_tokens: 20, cached_input_tokens: 32 } }));
    console.error('Controlled generation failure', prompt.includes('name: design-library'), process.argv.includes('--image'),
      prompt.includes('"patterns":[{'));
    process.exitCode = 1;
  `, { mode: 0o700 });
  const env = { ...process.env, CODEX_BIN: cli, APPFOUNDRY_CHECK_RUNNER: 'host' };
  assert.throws(() => execFileSync(process.execPath, ['bin/eval-web.mjs', '--case', 'habit-journal-app',
    '--compare-library', '--out', root], { env, stdio: 'pipe', timeout: 30000 }), { status: 1 });
  const batch = join(root, (await readdir(root)).find(file => file.startsWith('batch-')));
  const recovered = execFileSync(process.execPath, ['bin/eval-web.mjs', '--report', batch], { encoding: 'utf8' }).trim();
  const { results: [row, control], summary: [group], comparisons } = JSON.parse(await readFile(join(recovered, 'summary.json')));
  assert.equal(group.failures, 1);
  assert.equal(row.status, 'failed');
  assert.match(row.error, /Controlled generation failure false false false/);
  assert.equal(control.workflow, 'no-library');
  assert.match(control.error, /Controlled generation failure false false false/);
  assert.equal(row.workflow, 'relaxed');
  assert.equal(row.specDigest, control.specDigest);
  assert.equal(comparisons, 0);
  assert.equal(row.inputTokens, 425);
  assert.equal(row.imageEvents, 1);
  assert.equal(row.deliveryMs, null);
});
