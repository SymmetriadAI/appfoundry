import { browserHostUnavailable } from '../test-support/browser.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { assertBrowserHost, BrowserHostError } from '../lib/browser-host.mjs';
import { preflightPath, wireBrowserPreflight, writeBrowserPreflight } from '../lib/project-browser-preflight.mjs';
import { loadChecks, protectedCheckGuidance, protectedChecks, runChecks, validateProtectedChecks } from '../lib/stage-checks.mjs';

const run = { mode: 'new', platforms: ['web'], protocolVersion: 3 };
const source = 'src/article.mjs';
const lintRule = 'checks/no-var.mjs';
const browserTest = 'e2e/article.test.mjs';
const brief = {
  version: 1,
  audiences: [{ id: 'reader', name: 'Reader', needs: ['Read an article'] }],
  flows: [{
    id: 'open-article', platform: 'web', audienceId: 'reader',
    trigger: 'Select an article', steps: ['Open the article'], success: 'Article appears',
    edgeCases: ['Missing article displays an error'],
  }],
};
const checks = [
  { id: 'types', kind: 'typecheck', cwd: '.', script: 'typecheck' },
  { id: 'build', kind: 'build', cwd: '.', script: 'build' },
  { id: 'browser', kind: 'web-e2e', cwd: '.', script: 'test:e2e', flowIds: ['open-article'], testFiles: [browserTest] },
];
const lint = { id: 'lint', kind: 'lint', cwd: '.', script: 'lint', ruleFiles: [lintRule] };
const lintSource = `import { readFileSync } from 'node:fs';
const path = '${source}';
const contents = readFileSync(path, 'utf8');
if (/\\bvar\\s/.test(contents)) {
  console.error(path + ':1:1 no-var Use const or let instead.');
  process.exitCode = 1;
}
`;

async function project(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-project-quality-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  async function put(path, value) {
    const file = join(cwd, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  }

  const name = 'quality-fixture';
  const version = '1.0.0';
  const scripts = {
    lint: `node ${lintRule}`,
    typecheck: `node --check ${source}`,
    build: `node ${source}`,
    'test:e2e': `node --test ${browserTest}`,
    'check:payload': 'node checks/payload-budget.mjs',
  };
  async function setScripts(overrides = {}) {
    await put('package.json', { name, version, scripts: { ...scripts, ...overrides } });
  }
  async function setChecks(entries = [...checks, lint]) {
    await put('.appfoundry/checks.json', { version: 1, install: [{ cwd: '.', manager: 'npm' }], checks: entries });
  }

  await setScripts();
  await setChecks();
  await put('package-lock.json', { name, version, lockfileVersion: 3, requires: true, packages: { '': { name, version } } });
  await put(source, 'export const title = "Article";\n');
  await put(lintRule, lintSource);
  await put(browserTest, `import assert from 'node:assert/strict';
import test from 'node:test';
import { title } from '../${source}';
test('open-article', () => assert.equal(title, 'Article'));
`);
  await put('.appfoundry/brief.json', brief);
  await put('.appfoundry/ACCEPTANCE.md', '# Article renders');
  await put('.appfoundry/openapi.json', { openapi: '3.1.0', paths: {} });
  await put('.appfoundry/fixtures.json', { version: 1, operations: {} });
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', ['add', '--', '.'], { cwd });
  execFileSync('git', ['-c', 'user.name=AppFoundry Test', '-c', 'user.email=appfoundry@example.test',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Baseline generated project'], { cwd });
  return { cwd, put, setChecks, setScripts };
}

test('v3 requires a lint command and checked-in rule files while existing v2 runs still validate', async (t) => {
  const { cwd, setChecks } = await project(t);
  await setChecks(checks);
  await assert.rejects(loadChecks(cwd, run), /required check: lint/i);
  assert.equal((await loadChecks(cwd, { ...run, protocolVersion: 2 })).checks.length, checks.length);
  for (const ruleFiles of [undefined, []]) {
    await setChecks([...checks, { ...lint, ruleFiles }]);
    await assert.rejects(loadChecks(cwd, run), /ruleFiles/i);
  }
  await setChecks([...checks, { ...lint, ruleFiles: ['../outside.mjs'] }]);
  await assert.rejects(loadChecks(cwd, run), /outside|relative|worktree/i);
  await setChecks();
  assert.deepEqual((await loadChecks(cwd, run)).checks.at(-1).ruleFiles, [lintRule]);
});

test('lint rejects empty checks and scripts that mask a failed result', async (t) => {
  const { cwd, setScripts } = await project(t);
  for (const script of [
    'true', ':', 'eslint . || true', 'eslint .; exit 0', 'eslint . | cat',
    `node --check ${source}`, 'tsc --noEmit', `node --check ${source} && tsc --noEmit`,
  ]) {
    await setScripts({ lint: script });
    await assert.rejects(loadChecks(cwd, run), /actual package script|Lint check/i, script);
  }
  await setScripts({ lint: 'npm run lint:source', 'lint:source': 'eslint . || true' });
  await assert.rejects(loadChecks(cwd, run), /Lint check/i);
  await setScripts({ lint: 'tsc --noEmit && echo complete' });
  await assert.rejects(loadChecks(cwd, run), /actual lint command/i);
  await setScripts({ lint: `echo 'Running lint' && node ${lintRule} && node --check ${source}` });
  assert.equal((await loadChecks(cwd, run)).checks.at(-1).script, 'lint');
});

test('the worker executes lint and a byte budget check and records failing and passing evidence', { skip: browserHostUnavailable }, async (t) => {
  const previous = process.env.APPFOUNDRY_CHECK_RUNNER;
  process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
  t.after(() => { if (previous === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER; else process.env.APPFOUNDRY_CHECK_RUNNER = previous; });
  const { cwd, put, setChecks } = await project(t);
  await setChecks([...checks, lint, { id: 'payload', kind: 'performance', requiresBrowser: false, cwd: '.', script: 'check:payload' }]);
  await put('checks/payload-budget.mjs', `import { statSync } from 'node:fs';
const bytes = statSync('${source}').size;
console.log('Payload ' + bytes + ' B / 96 B');
if (bytes > 96) process.exitCode = 1;
`);
  await put(source, 'var message = "' + 'x'.repeat(100) + '";\nexport const title = "Article";\n');

  const failed = await runChecks({ cwd, run });
  assert.equal(failed.passed, false);
  const failedLint = failed.evidence.find(({ kind }) => kind === 'lint');
  assert.equal(failedLint.exitCode, 1);
  assert.equal(failedLint.infrastructure, false);
  assert.match(failedLint.output, /src\/article\.mjs:1:1 no-var/);
  const failedBudget = failed.evidence.find(({ kind }) => kind === 'performance');
  assert.equal(failedBudget.exitCode, 1);
  assert.match(failedBudget.output, /Payload \d+ B \/ 96 B/);
  const report = JSON.parse(await readFile(join(cwd, '.appfoundry', 'verification.json'), 'utf8'));
  assert.deepEqual(report.evidence, failed.evidence);

  await put(source, 'export const title = "Article";\n');
  const passed = await runChecks({ cwd, run: { ...run, repairCount: 1 } });
  const hostReady = await assertBrowserHost().then(() => true, error => {
    if (error instanceof BrowserHostError) return false;
    throw error;
  });
  assert.equal(passed.passed, hostReady);
  assert.equal(passed.attempt, 2);
  for (const kind of ['lint', 'performance']) {
    assert.equal(passed.evidence.find((check) => check.kind === kind).exitCode, 0);
  }
});

test('debug sees protected helpers outside testFiles without exposing scripts or hashes', async (t) => {
  const { cwd, put } = await project(t);
  const helper = 'tests/support/web-helpers.mjs';
  await put(helper, 'export const retries = 0;');
  execFileSync('git', ['add', '--', helper], { cwd });
  const baseline = await protectedChecks(cwd, run);
  const guidance = protectedCheckGuidance(baseline);
  assert.deepEqual(guidance.files, [...baseline.files.keys()].sort());
  assert(guidance.files.includes(helper));
  assert(!guidance.files.includes(source));
  assert(guidance.scripts.includes('.: test:e2e'));
  assert(guidance.scripts.includes('.: pretest:e2e'));
  assert(!JSON.stringify(guidance).includes(baseline.files.get(helper)));
  assert(!JSON.stringify(guidance).includes(baseline.scripts.get('.: test:e2e')));
  await put(helper, 'export const retries = 3;');
  await assert.rejects(validateProtectedChecks(cwd, run, baseline), /protected acceptance input: tests\/support\/web-helpers/);
});

test('a repair can add lint rules and regressions while preserving existing executable checks', async (t) => {
  const { cwd, put, setChecks, setScripts } = await project(t);
  const runtimeRule = 'checks/no-empty-title.mjs';
  const baselineLint = { ...lint, ruleFiles: [lintRule, runtimeRule] };
  const baselineScripts = {
    lint: 'npm run lint:source && npm run lint:runtime',
    'lint:source': `node ${lintRule}`,
    'lint:runtime': `node ${runtimeRule}`,
  };
  await put(runtimeRule, `import { title } from '../${source}';
if (!title.trim()) process.exitCode = 1;
`);
  await setScripts(baselineScripts);
  await setChecks([...checks, baselineLint]);
  const baseline = await protectedChecks(cwd, run);
  const extraRule = 'checks/no-debugger.mjs';
  const regressionTest = 'e2e/keyboard.test.mjs';
  const addedLint = { ...lint, id: 'lint-debugger', script: 'lint:debugger', ruleFiles: [extraRule] };
  const addedRegression = { ...checks[2], id: 'keyboard', script: 'test:keyboard', testFiles: [regressionTest] };
  const extendedScripts = {
    ...baselineScripts,
    'lint:debugger': `node ${extraRule}`,
    'test:keyboard': `node --test ${regressionTest}`,
  };
  await put(extraRule, `import { readFileSync } from 'node:fs';
if (/\\bdebugger\\b/.test(readFileSync('${source}', 'utf8'))) process.exitCode = 1;
`);
  await put(regressionTest, `import assert from 'node:assert/strict';
import test from 'node:test';
test('open-article keyboard alternative', () => assert.equal('Enter'.toLowerCase(), 'enter'));
`);
  await setScripts(extendedScripts);
  await setChecks([...checks, baselineLint, addedLint, addedRegression]);
  await validateProtectedChecks(cwd, run, baseline);

  await put(lintRule, lintSource + '\n// Changed a previously accepted rule.\n');
  await assert.rejects(validateProtectedChecks(cwd, run, baseline), /protected.*no-var\.mjs/i);
  await put(lintRule, lintSource);
  for (const name of ['lint', 'lint:source', 'lint:runtime']) {
    await setScripts({ ...extendedScripts, [name]: `node ${lintRule} --changed` });
    await assert.rejects(validateProtectedChecks(cwd, run, baseline), /protected.*script|lint scripts/i, name);
  }
  await setScripts(extendedScripts);
  await setChecks([...checks, addedLint, addedRegression]);
  await assert.rejects(validateProtectedChecks(cwd, run, baseline), /preserve existing check entries/i);
});

test('a restricted macOS verifier runs static checks and records each blocked browser check', {
  skip: process.platform !== 'darwin',
}, async t => {
  const { cwd, put, setChecks } = await project(t);
  await setChecks([...checks, lint, { id: 'legacy-budget', kind: 'performance', cwd: '.', script: 'check:payload' }]);
  await put(browserTest, "throw Error('browser script should never execute');");
  const oldSandbox = process.env.CODEX_SANDBOX;
  const oldRunner = process.env.APPFOUNDRY_CHECK_RUNNER;
  t.after(() => {
    if (oldSandbox === undefined) delete process.env.CODEX_SANDBOX;
    else process.env.CODEX_SANDBOX = oldSandbox;
    if (oldRunner === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER;
    else process.env.APPFOUNDRY_CHECK_RUNNER = oldRunner;
  });
  process.env.CODEX_SANDBOX = 'seatbelt';
  process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
  const report = await runChecks({ cwd, run });
  assert.equal(report.passed, false);
  assert.equal(report.infrastructure, true);
  assert.deepEqual(report.evidence.filter(entry => entry.passed).map(entry => entry.id), ['install-1', 'types', 'build', 'lint']);
  const blocked = report.evidence.filter(entry => !entry.passed);
  assert.deepEqual(blocked.map(entry => entry.id), ['browser', 'legacy-budget']);
  for (const entry of blocked) {
    assert.equal(entry.exitCode, null);
    assert.equal(entry.infrastructure, true);
    assert.match(entry.output, /macOS.*Linux/);
  }
});

test('integration wires package scripts and Playwright configs idempotently, including workspaces', async t => {
  const { cwd, put } = await project(t);
  await put('apps/web/package.json', { type: 'module', scripts: {
    'test:browser': 'node bootstrap.mjs || node repair.mjs', 'pretest:browser': 'node prepare.mjs',
    'appfoundry:test:browser': 'node existing.mjs',
  } });
  await put('apps/web/playwright.config.js', 'export default {};\n');
  await put('playwright.config.cjs', "'use strict';\nmodule.exports = {};\n");
  const manifest = { checks: [...(await loadChecks(cwd, run)).checks,
    { kind: 'web-e2e', script: 'test:browser', manager: 'npm', cwd: 'apps/web' }] };
  await writeBrowserPreflight(cwd);
  await wireBrowserPreflight(cwd, manifest);
  const read = path => readFile(join(cwd, path), 'utf8');
  const files = ['package.json', 'apps/web/package.json', 'playwright.config.cjs', 'apps/web/playwright.config.js'];
  const before = await Promise.all(files.map(read));
  await wireBrowserPreflight(cwd, manifest);
  assert.deepEqual(await Promise.all(files.map(read)), before);
  assert.equal(JSON.parse(before[0]).scripts['test:e2e'], 'node ./' + preflightPath + ' && node --test ' + browserTest);
  const scripts = JSON.parse(before[1]).scripts;
  assert.equal(scripts['pretest:browser'], 'node ../../' + preflightPath + ' && node prepare.mjs');
  assert.equal(scripts['test:browser'], 'node ../../' + preflightPath + ' && npm run appfoundry:test:browser:run --');
  assert.equal(scripts['appfoundry:test:browser:run'], 'node bootstrap.mjs || node repair.mjs');
  assert.match(before[2], /require\('\.\/\.appfoundry\/browser-preflight.cjs'\)/);
  assert.match(before[3], /import '\.\.\/\.\.\/\.appfoundry\/browser-preflight.cjs'/);
  assert.match(await read(preflightPath), /lsappinfo/);
});
