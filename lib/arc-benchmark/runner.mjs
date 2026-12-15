import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { applications, catalog, readAuthorInputs, readTask, revision, upstream, verifyUpstream } from './catalog.mjs';
import { inRail, checkRailInput } from './rail.mjs';

export function loopback(input) {
  const url = new URL(input);
  assert(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
    url.port && !url.username && !url.password && !url.hash && !url.search,
  'Use a fresh local test instance, e.g. http://127.0.0.1:3000/');
  return url.href;
}

// Do not trust Playwright's "ok" alone. Skipped or expected-failing tests can
// also satisfy that flag. Use the pinned scenario inventory as denominator.
export function pairCases(cases, report, listing = false, diagnostic) {
  assert(cases.length, 'Empty scope');
  assert.deepEqual(report.errors, [], 'Playwright runner failed');
  const unpack = suite => [...suite.specs, ...(suite.suites ?? []).flatMap(unpack)];
  const specs = report.suites.flatMap(unpack);
  const titles = new Map(specs.map(spec => [spec.title, spec]));
  assert.equal(titles.size, specs.length, 'Duplicate test title');
  assert.equal(specs.length, cases.length, 'Different numbers of scenarios and tests');
  return cases.map(item => {
    const spec = titles.get(item.title);
    assert(spec && spec.file === item.requirement + '.spec.ts', 'Unmatched scenario: ' + item.id);
    assert.equal(spec.tests.length, 1, item.id);
    const [test] = spec.tests;
    assert.equal(test.expectedStatus, 'passed', item.id);
    const link = { ...item, file: spec.file, line: spec.line };
    if (listing) return link;
    assert.equal(test.results.length, 1, 'Invalid number of attempts: ' + item.id);
    const [result] = test.results;
    assert(['passed', 'failed', 'timedOut', 'skipped', 'interrupted'].includes(result.status));
    const row = { ...link, status: result.status, ms: result.duration };
    const annotations = result.annotations ?? test.annotations ?? [];
    const aliases = annotations.filter(note => note.type === 'appfoundry-name').map(note => note.description);
    for (const id of aliases) assert(diagnostic?.rules.some(rule => rule.id === id), 'Unexpected name alias: ' + id);
    if (aliases.length) row.aliases = aliases;
    // A synchronous locator may be used to prove absence. Record the
    // extra lookup separately from confirmed static alias selections.
    const lookups = annotations.filter(note => note.type === 'appfoundry-lookup').map(note => note.description);
    for (const id of lookups) assert(id && diagnostic?.history?.id === id, 'Unexpected name lookup: ' + id);
    if (lookups.length) row.nameLookups = [...new Set(lookups)];
    if (result.error?.message) row.error = stripVTControlCharacters(result.error.message).slice(0, 1200);
    return row;
  });
}

export function summarize(cases) {
  const status = state => cases.filter(row => row.status === state).length;
  const passed = status('passed');
  const failed = status('failed');
  const timedOut = status('timedOut');
  const unrun = cases.length - passed - failed - timedOut;
  const requirements = new Set(cases.map(row => row.requirement));
  const incomplete = new Set(cases.filter(row => row.status !== 'passed').map(row => row.requirement));
  return { total: cases.length, passed, failed, timedOut, unrun,
    requirements: requirements.size, completeRequirements: requirements.size - incomplete.size };
}

async function invoke(app, folder, url, pilot, diagnostic) {
  const outputFile = join(folder, app + '.json');
  const env = { ...process.env, ARC_BENCH_TEST_DIR: join(upstream, 'arc-bench', app, 'tests'),
    ARC_BENCH_BASE_URL: url ?? 'http://127.0.0.1:1/', PLAYWRIGHT_JSON_OUTPUT_FILE: outputFile };
  if (diagnostic) {
    env.ARC_BENCH_TEST_DIR = diagnostic.directory;
    env.NODE_PATH = join(upstream, 'node_modules');
  }
  const args = ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.config.cjs',
    '--reporter=json', '--output', join(folder, 'evidence-' + app)];
  if (pilot) args.push('--grep', 'REQ-(3|4)\\.');
  if (!url) args.push('--list');
  let code = 0;
  try {
    await promisify(execFile)(process.execPath, args, { cwd: upstream, env, maxBuffer: 8_000_000 });
  } catch (error) {
    if (!url || error.code !== 1) throw error;
    code = 1;
  }
  const report = JSON.parse(await readFile(outputFile, 'utf8'));
  if (report.errors.length) throw new Error(report.errors.map(error => error.message).join('\n'));
  return { report, code };
}

export async function run(scope, target, { compatNames = false } = {}) {
  assert(!compatNames || (scope === 'ctrip' && target), 'Name diagnostics require a Ctrip URL');
  const tree = verifyUpstream();
  const audit = scope === 'audit';
  const pilot = scope === 'rail';
  const apps = audit ? applications : [pilot ? '12306' : scope];
  assert(apps.every(app => applications.includes(app)), 'Unknown task');
  assert(!audit || !target, 'Audit only lists tests. Choose an application to run them.');
  const url = audit ? undefined : loopback(target);
  if (url) {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    await response.body?.cancel();
    assert(response.ok, 'Expected local application HTML at entry URL, got HTTP ' + response.status);
  }
  const root = resolve('test-results/arc-runs');
  await mkdir(root, { recursive: true });
  const folder = await mkdtemp(join(root, scope + (compatNames ? '-name-diagnostic-' : '-score-')));
  console.log(folder);
  const result = { revision, scope, url, node: process.version, applications: [] };
  let diagnostic;
  if (compatNames) {
    const { prepareNameDiagnostic } = await import('./name-compat.mjs');
    diagnostic = await prepareNameDiagnostic(folder, tree);
    result.scope = 'ctrip-name-diagnostic';
    result.diagnostic = diagnostic.metadata;
    console.log('Name compatibility diagnostic only. Excluded from official scores.');
  }
  if (audit) {
    result.rail = checkRailInput(readTask('12306'));
    console.log('AppFoundry v2', JSON.stringify(result.rail));
  }
  for (const app of apps) {
    const { cases, ...stats } = catalog(app, readTask(app), tree);
    const selected = pilot ? cases.filter(c => inRail(c.requirement)) : cases;
    let imported;
    if (audit) {
      const { auditImport } = await import('./audit-import.mjs');
      imported = await auditImport(await readAuthorInputs(app), join(folder, app + '-preflight'));
      assert.deepEqual(imported.trace.scenarios.map(s => s.id), cases.map(c => c.id));
    }
    const { report, code } = await invoke(app, folder, url, pilot, diagnostic);
    const paired = pairCases(selected, report, audit, diagnostic?.metadata);
    const summary = audit ? { mapped: paired.length, imported: imported.summary } : summarize(paired);
    if (audit) paired.forEach((item, i) => {
      const { feature, acceptance } = imported.trace.scenarios[i];
      Object.assign(item, { feature, acceptance });
    });
    if (!audit) assert.equal(code === 0, summary.failed + summary.timedOut + summary.unrun === 0,
      'Invalid trial. Check the raw Playwright report for setup errors or skipped tests.');
    const line = { ...stats, fullSuite: cases.length, ...summary };
    if (diagnostic) {
      line.casesUsingAliases = paired.filter(c => c.aliases).length;
      line.casesWithNameLookups = paired.filter(c => c.nameLookups).length;
    }
    console.log(app, JSON.stringify(line));
    result.applications.push({ ...line, cases: paired });
  }
  if (diagnostic) verifyUpstream();
  await writeFile(join(folder, diagnostic ? 'diagnostic.json' : 'summary.json'), JSON.stringify(result, null, 2) + '\n');
  return { folder, result };
}
