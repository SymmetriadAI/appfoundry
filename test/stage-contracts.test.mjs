import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { browserHostUnavailable } from '../test-support/browser.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkDiagnostic, isNewCheckMappingError, loadChecks, protectedChecks, runChecks, validateDraftNpmLocks, validateProtectedChecks } from '../lib/stage-checks.mjs';
import { prototypeTargets } from '../lib/stage-prototype.mjs';
import { validateInterfaces, validateScreens } from '../lib/stage-validation.mjs';

test('a large set of missing screenshots cannot hide browser failures or diagnostics from stderr', () => {
  const missing = Array.from({ length: 150 }, (_, i) => 'Missing required browser evidence for flow ' + i);
  const output = checkDiagnostic({ stdout: 'Upload failed\n' + 'x'.repeat(8500) + '\nNetwork.getResponseBody',
    stderr: 'Unexpected navigation\n' + 'y'.repeat(7600) + '\nExit 1' }, missing);
  assert.ok(output.length <= 6000);
  for (const text of ['Upload failed', 'Network.getResponseBody', 'Unexpected navigation', 'Exit 1', missing[0], missing.at(-1)]) {
    assert.ok(output.includes(text));
  }
  assert.equal(checkDiagnostic({ stdout: 'ok\n', stderr: '' }, ['Missing screenshot']), 'ok\nMissing screenshot');
});

async function project(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-stage-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  async function put(path, value) {
    const file = join(cwd, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return { cwd, put };
}

test('npm draft lock preflight catches missing SHA-512 padding before the network install', async t => {
  const { cwd, put } = await project(t);
  const spec = { install: [{ cwd: 'api', manager: 'npm' }, { cwd: 'web', manager: 'pnpm' }] };
  const digest = 'sha512-' + Buffer.alloc(64, 42).toString('base64');
  const lock = integrity => put('api/package-lock.json', {
    packages: { '': { name: 'pilot' }, 'node_modules/pg': { integrity }, 'node_modules/workspace': { link: true } },
  });
  await lock(digest.slice(0, -2));
  await assert.rejects(validateDraftNpmLocks(cwd, spec), /malformed SHA-512.*node_modules\/pg/);
  await lock(digest);
  await validateDraftNpmLocks(cwd, spec);
});

const dualBrief = {
  version: 1,
  audiences: [{ id: 'reader', name: 'Reader', needs: ['Save an article'] }],
  flows: ['web', 'mobile'].map((platform) => ({
    id: `read-${platform}`, platform, audienceId: 'reader', trigger: 'Open a book',
    steps: ['Choose an article'], success: 'Article is shown', edgeCases: ['Article does not exist'],
  })),
  changedFlowIds: ['read-web'],
};
const webIncrement = { mode: 'incremental', platforms: ['web'] };
const pagesPath = '.appfoundry/pages.json';

function commit(cwd, message) {
  execFileSync('git', ['add', '--', '.'], { cwd });
  execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=AppFoundry Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message,
  ], { cwd });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
}

test('incremental page catalog retains historical platforms, while changed pages stay in scope', async (t) => {
  const { cwd, put } = await project(t);
  const catalog = {
    version: 1,
    pages: ['web', 'mobile'].map((platform) => ({
      id: `library-${platform}`, title: 'Library', route: '/', platform, flowIds: [`read-${platform}`], states: ['default'],
    })),
    changedPageIds: ['library-web'],
  };
  await put('.appfoundry/brief.json', dualBrief);
  await put('.appfoundry/pages.json', catalog);
  assert.equal((await validateScreens(cwd, webIncrement)).pages.length, 2);
  await put('.appfoundry/pages.json', { ...catalog, changedPageIds: ['library-mobile'] });
  await assert.rejects(validateScreens(cwd, webIncrement), /changedPageIds/);
});

test('incremental prototypes cannot omit new or materially changed pages since the imported Git baseline', async (t) => {
  const { cwd, put } = await project(t);
  const library = {
    id: 'library', title: 'Library', route: '/', platform: 'web', surface: 'product',
    flowIds: ['read-web'], states: ['default'],
  };
  await put('.appfoundry/brief.json', { ...dualBrief, flows: [dualBrief.flows[0]] });
  await put(pagesPath, { version: 1, pages: [library] });
  execFileSync('git', ['init', '-q'], { cwd });
  const baseCommit = commit(cwd, 'Import source project');
  const run = { ...webIncrement, baseCommit, protocolVersion: 6 };
  const savedFlow = { ...dualBrief.flows[0], id: 'save-page', trigger: 'Save an article' };
  const bookmarks = { ...library, id: 'bookmarks', title: 'Bookmarks', route: '/bookmarks', flowIds: ['save-page'] };
  const updatedLibrary = { ...library, states: ['default', 'empty'] };
  const next = { version: 1, pages: [updatedLibrary, bookmarks], changedPageIds: [] };
  await put('.appfoundry/brief.json', {
    ...dualBrief, flows: [dualBrief.flows[0], savedFlow], changedFlowIds: ['save-page'],
  });
  await put(pagesPath, next);
  commit(cwd, 'Checkpoint carrying the updated catalog');

  assert.deepEqual((await validateScreens(cwd, { ...run, protocolVersion: 4 })).changedPageIds, []);
  assert.deepEqual((await validateScreens(cwd, { ...run, planDigest: 'a'.repeat(64) })).changedPageIds, []);
  await assert.rejects(validateScreens(cwd, run), /changedPageIds.*library, bookmarks/);
  await put(pagesPath, { ...next, changedPageIds: ['bookmarks'] });
  await assert.rejects(validateScreens(cwd, run), /changedPageIds.*library/);
  await put(pagesPath, { ...next, changedPageIds: ['bookmarks', 'library'] });
  const catalog = await validateScreens(cwd, run);
  assert.deepEqual(prototypeTargets(catalog, run.mode).map(page => page.id), ['library', 'bookmarks']);
});

test('backend-only increments keep the prototype list empty and may classify retained legacy surfaces', async (t) => {
  const { cwd, put } = await project(t);
  const pages = ['web', 'mobile'].map(platform => ({
    id: `library-${platform}`, title: 'Library', route: '/', platform,
    flowIds: [`read-${platform}`], states: ['default'],
  }));
  await put('.appfoundry/brief.json', dualBrief);
  await put(pagesPath, { version: 1, pages });
  execFileSync('git', ['init', '-q'], { cwd });
  const baseCommit = commit(cwd, 'Import legacy catalog');
  const run = { ...webIncrement, baseCommit, protocolVersion: 6 };
  const migrated = pages.map(page => ({ ...page, surface: 'product' }));
  const next = { version: 1, pages: migrated, changedPageIds: [] };
  await put(pagesPath, next);
  const catalog = await validateScreens(cwd, run);
  assert.deepEqual(prototypeTargets(catalog, run.mode), []);

  await put(pagesPath, { ...next, pages: [migrated[0], { ...migrated[1], route: '/articles' }] });
  await assert.rejects(validateScreens(cwd, run), /outside the selected platforms: library-mobile/);
});

test('the first incremental catalog covers all selected pages when the imported repository has none', async (t) => {
  const { cwd, put } = await project(t);
  await put('.appfoundry/brief.json', { ...dualBrief, flows: [dualBrief.flows[0]] });
  execFileSync('git', ['init', '-q'], { cwd });
  const baseCommit = commit(cwd, 'Import project without a page catalog');
  const run = { ...webIncrement, baseCommit, protocolVersion: 6 };
  const next = {
    version: 1, pages: [{
      id: 'library', title: 'Library', route: '/', platform: 'web', surface: 'product',
      flowIds: ['read-web'], states: ['default'],
    }], changedPageIds: [],
  };
  await put(pagesPath, next);
  await assert.rejects(validateScreens(cwd, run), /changedPageIds.*library/);
  await put(pagesPath, { ...next, changedPageIds: ['library'] });
  assert.equal(prototypeTargets(await validateScreens(cwd, run), run.mode)[0].id, 'library');
});

test('verification records real exit codes and preserves an out-of-scope native regression check', { skip: browserHostUnavailable }, async (t) => {
  const previous = process.env.APPFOUNDRY_CHECK_RUNNER;
  process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
  t.after(() => { if (previous === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER; else process.env.APPFOUNDRY_CHECK_RUNNER = previous; });
  const { cwd, put } = await project(t);
  const pkg = {
    name: 'verification-test',
    version: '1.0.0',
    scripts: { typecheck: 'node --check check.mjs', build: 'node check.mjs', browser: 'node browser.test.mjs', native: 'node native.test.mjs' },
  };
  await put('package.json', pkg);
  await put('package-lock.json', {
    name: pkg.name, version: pkg.version, lockfileVersion: 3,
    requires: true, packages: { '': { name: pkg.name, version: pkg.version } },
  });
  await put('check.mjs', 'export const built = true;');
  await put('browser.test.mjs', 'process.exitCode = 12;');
  await put('native.test.mjs', 'throw new Error("Recorded but outside this run");');
  await put('.appfoundry/brief.json', dualBrief);
  await put('.appfoundry/checks.json', {
    version: 1, install: [{ cwd: '.', manager: 'npm' }],
    checks: [
      { id: 'types', kind: 'typecheck', cwd: '.', script: 'typecheck' },
      { id: 'build', kind: 'build', cwd: '.', script: 'build' },
      { id: 'web', kind: 'web-e2e', cwd: '.', script: 'browser', flowIds: ['read-web'], testFiles: ['browser.test.mjs'] },
      { id: 'native', kind: 'native-e2e', cwd: '.', script: 'native', flowIds: ['read-mobile'], testFiles: ['native.test.mjs'] },
    ],
  });
  assert.equal((await loadChecks(cwd, webIncrement)).checks.length, 4);
  const failed = await runChecks({ cwd, run: webIncrement });
  assert.equal(failed.passed, false);
  assert.equal(failed.evidence.find(({ id }) => id === 'web').exitCode, 12);
  assert.deepEqual(failed.skipped, [{ id: 'native', kind: 'native-e2e', reason: 'platform-outside-run' }]);
  await put('browser.test.mjs', 'import assert from "node:assert/strict"; assert.equal(typeof fetch, "function");');
  const passed = await runChecks({ cwd, run: { ...webIncrement, repairCount: 1 } });
  assert.equal(passed.passed, true);
  assert.equal(passed.attempt, 2);
});

test('parallel ownership accepts directory notation and rejects escapes and collisions', async (t) => {
  const { cwd, put } = await project(t);
  await put('.appfoundry/openapi.json', { openapi: '3.1.0', info: { title: 'Test', version: '1' }, paths: {} });
  await put('.appfoundry/fixtures.json', { version: 1, operations: {} });
  const planPath = '.appfoundry/implementation.json';
  await put(planPath, { version: 1, frontend: ['./apps/web/**', 'apps/mobile/'], backend: ['supabase/'] });
  assert.deepEqual(await validateInterfaces(cwd), {
    version: 1, frontend: ['apps/web', 'apps/mobile'], backend: ['supabase'],
  });
  await put(planPath, { version: 1, frontend: ['../outside'], backend: [] });
  await assert.rejects(validateInterfaces(cwd), /Invalid owned path.*outside/);
  await put(planPath, { version: 1, frontend: ['apps/Web/'], backend: ['apps/web/api'] });
  await assert.rejects(validateInterfaces(cwd), /Parallel work scopes overlap at apps\/Web/);
});

test('v2 repair may append regression checks while preserving prior evidence', async (t) => {
  const { cwd, put } = await project(t);
  const scoped = { ...webIncrement, protocolVersion: 2 };
  const pkg = {
    name: 'repair-harness',
    scripts: { build: 'node build.mjs', typecheck: 'node --check build.mjs', e2e: 'node old.test.mjs' },
  };
  const install = [{ cwd: '.', manager: 'npm' }];
  const baselineChecks = [
    { id: 'build', kind: 'build', cwd: '.', script: 'build' },
    { id: 'types', kind: 'typecheck', cwd: '.', script: 'typecheck' },
    { id: 'browser', kind: 'web-e2e', cwd: '.', script: 'e2e', flowIds: ['read-web'], testFiles: ['old.test.mjs'] },
  ];
  await put('package.json', pkg);
  await put('package-lock.json', {});
  await put('old.test.mjs', 'import "node:test";');
  await put('.appfoundry/brief.json', dualBrief);
  for (const spec of ['ACCEPTANCE.md', 'openapi.json', 'fixtures.json']) await put(`.appfoundry/${spec}`, '{}');
  await put('.appfoundry/checks.json', { version: 1, install, checks: baselineChecks });
  execFileSync('git', ['init', '-q'], { cwd });
  const baseline = await protectedChecks(cwd, scoped);
  await put('package.json', { ...pkg, scripts: { ...pkg.scripts, regression: 'node new.test.mjs' } });
  await put('new.test.mjs', 'import "node:test";');
  const added = { ...baselineChecks[2], id: 'regression', script: 'regression', testFiles: ['new.test.mjs'] };
  await put('.appfoundry/checks.json', { version: 1, install, checks: [...baselineChecks, { ...added, flowIds: [] }] });
  await assert.rejects(validateProtectedChecks(cwd, scoped, baseline), error =>
    error.message.includes('needs flowIds') && isNewCheckMappingError(error, baseline));
  assert.equal(isNewCheckMappingError(new Error('Check browser needs flowIds.'), baseline), false);
  assert.equal(isNewCheckMappingError(new Error('Debug changed protected acceptance input: old.test.mjs.'), baseline), false);
  await put('.appfoundry/checks.json', { version: 1, install, checks: [...baselineChecks, added] });
  await validateProtectedChecks(cwd, scoped, baseline);
  await put('.appfoundry/checks.json', { version: 1, install, checks: [baselineChecks[0], baselineChecks[1], added] });
  await assert.rejects(validateProtectedChecks(cwd, scoped, baseline), /preserve existing check entries/);
});
