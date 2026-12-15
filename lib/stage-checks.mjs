import { lstat, readFile, unlink } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { join, posix } from 'node:path';
import { assertBrowserHost, BrowserHostError } from './browser-host.mjs';
import { CheckInfrastructureError, createCheckRunner } from './check-runner.mjs';
import { configuredTimeout, processEnvironment, safeDiagnostic } from './codex.mjs';
import { MAX_STAGE_IMAGE_BYTES, maxCaptureHeight, assert, fileExists, fingerprint, parseIds, paths, readJSON, replaceWorkerOutput, trackedPaths, within } from './stage-files.mjs';
import { prototypeLocales, prototypeTargets } from './stage-prototype.mjs';
import { usesWebDesignContract } from './web-design-contract.mjs';
import { usesExperience } from './web-experience.mjs';
import { interactionChecks, readInteractionEvidence } from './interaction-evidence.mjs';
import { validateBrief, validateScreens } from './stage-validation.mjs';
import { moduleTests } from './module-handoff.mjs';
import { serviceFlow, traceRequirements } from './requirements.mjs';
import { applicationChecks, compareMutation, readScenarioEvidence, rehearsalChecks, scenarioChecks, summarizeScenarios } from './scenario-checks.mjs';
import { usesWebTasks } from './catalog.mjs';
import { trialCheck, trialResults } from './web-trials.mjs';
import { visualCheck, visualResults } from './visual-repair.mjs';
import { inRepairSnapshot } from './web-repair.mjs';

const installs = {
  npm: { args: ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], lock: 'package-lock.json' },
  pnpm: { args: ['install', '--frozen-lockfile', '--ignore-scripts'], lock: 'pnpm-lock.yaml' },
  yarn: { args: ['install', '--frozen-lockfile', '--ignore-scripts'], lock: 'yarn.lock' },
  'yarn-modern': { args: ['install', '--immutable', '--mode=skip-build'], lock: 'yarn.lock', command: 'yarn' },
  bun: { args: ['install', '--frozen-lockfile', '--ignore-scripts'], lock: 'bun.lock' },
};

const checkTypes = new Set(['typecheck', 'build', 'web-e2e', 'native-e2e', 'backend', 'lint', 'performance']);
const e2e = { web: 'web-e2e', mobile: 'native-e2e' };
const missingEnvironment = /spawn .* ENOENT|Executable doesn.t exist at .*playwright|Please run the following command to download new browsers|No (?:connected|available) devices|no devices\/emulators found|no booted simulators|neither ANDROID_HOME nor ANDROID_SDK_ROOT|JAVA_HOME is not set|(?:maestro|adb|xcrun): (?:command )?not found|EAI_AGAIN|ENOTFOUND.*(?:npm|registry)|Cannot connect to the Docker daemon/i;
const testPath = /(^|\/)(tests?|__tests__|e2e|playwright|maestro)(\/|$)|(?:^|\/)(?:playwright|vitest|jest)\.config\.[^/]+$|\.(spec|test)\.[^.]+$/i;
const scriptName = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/;
const noCheck = /(?:^|\s)--(?:pass-with-no-tests|passWithNoTests)(?:$|[\s=])/i;
const masksFailure = /(?:;|\|\|)\s*(?:true|:|echo|printf|exit\s+0)(?=$|[\s;)'"]|&&|\|\|)/i;
const noOpCommand = /^(?:true|:|echo|printf|exit\s+0)(?=$|\s)/i;
const lossyPipe = /(?<!\|)\|(?!\|)\s*(?:cat|tee)(?=$|[\s;)'"])/;
const pipefail = /(?:^|[;'"\s])(?:set\s+-o\s+pipefail|bash\s+-o\s+pipefail)\b/;
const localScript = /^(?:npm run(?:-script)?|pnpm run|yarn run|bun run)\s+([A-Za-z0-9:_-]+)$/;
const syntaxOnly = /^(?:(?:npx|pnpm exec|yarn exec|bunx)\s+)?(?:node\s+(?:--check|-c)|tsc)(?=$|\s)/;

function localPath(cwd, file) {
  return cwd === '.' ? file : posix.join(cwd, file);
}

function lintScripts(scripts, id, script) {
  const visited = new Map();
  const active = new Set();
  const failure = `Lint check ${id} needs an actual lint command that propagates failures.`;
  function visit(name) {
    assert(!active.has(name), `Lint check ${id} references a cyclic package script: ${name}.`);
    if (visited.has(name)) return visited.get(name);
    const entry = scripts?.[name];
    const body = typeof entry === 'string' ? entry.trim() : '';
    assert(body && !masksFailure.test(body) &&
      !/(?:^|\s)--(?:exit-zero|pass-with-no-files|pass-with-no-tests|passWithNoTests)(?:$|[\s=])/i.test(body) &&
      (!lossyPipe.test(body) || pipefail.test(body)), failure);
    active.add(name);
    const checks = body.split('&&').map(part => {
      const command = part.trim();
      const target = localScript.exec(command)?.[1];
      if (target) return visit(target);
      return command.length > 0 && !syntaxOnly.test(command) && !noOpCommand.test(command);
    });
    active.delete(name);
    const containsLint = checks.some(Boolean);
    visited.set(name, containsLint);
    return containsLint;
  }
  assert(visit(script), failure);
  return visited.keys();
}

async function lintRuleFiles(cwd, spec) {
  assert(Array.isArray(spec.ruleFiles) && spec.ruleFiles.length > 0, `Lint check ${spec.id} needs ruleFiles.`);
  const files = new Set();
  for (const file of spec.ruleFiles) {
    await within(cwd, file);
    files.add(posix.normalize(file));
  }
  return [...files];
}

export function needsBrowser(spec, includesWeb) {
  return spec.kind === 'web-e2e' || (spec.requiresBrowser ?? (spec.kind === 'performance' && includesWeb));
}

const snapshotSize = { desktop: [1440, 900], narrow: [390, 844], tablet: [768, 1024] };

export function browserViewports() {
  return Object.fromEntries(Object.entries(snapshotSize).map(([key, [width, height]]) => [key, { width, height }]));
}
const snapshotRoot = 'test-results/appfoundry';
export const snapshotPath = /^test-results\/appfoundry\/[a-z0-9][a-z0-9.-]{0,119}\.png$/;

function snapshotKey({ pageId, locale, viewport }) {
  return `${pageId}:${locale}:${viewport}`;
}

async function validateSnapshotPlan(cwd, manifest, run) {
  if (!usesWebDesignContract(run) && manifest.checks.every(check => check.visualSnapshots === undefined)) return;
  const catalog = await validateScreens(cwd, run);
  const pages = new Set(catalog.pages.filter(page => page.platform === 'web').map(page => page.id));
  const acceptancePath = '.appfoundry/acceptance.json';
  const acceptance = usesWebDesignContract(run) && await fileExists(cwd, acceptancePath)
    ? await readJSON(cwd, acceptancePath) : null;
  const landings = new Set(acceptance?.cases.map(entry => entry.landing?.pageId).filter(Boolean));
  const outputs = new Set();
  const keys = new Set();
  const fullPages = new Set();
  for (const check of manifest.checks) {
    if (check.visualSnapshots === undefined) continue;
    assert(check.kind === 'web-e2e' && Array.isArray(check.visualSnapshots),
      `Check ${check.id} visualSnapshots must be an array on a Web E2E check.`);
    for (const entry of check.visualSnapshots) {
      assert(typeof entry?.viewport === 'string' && Object.hasOwn(snapshotSize, entry.viewport),
        `Invalid viewport for ${check.id}. Use a checks.json string: ${Object.keys(snapshotSize).join(', ')}. Pass dimensions to the browser only.`);
      const key = snapshotKey(entry);
      // The original viewport check is protected. A subsequent regression may
      // add one longer capture of that page, at a separate path.
      const additional = run.protocolVersion >= 12 && entry.fullPage === true && !fullPages.has(key);
      assert(entry && typeof entry.path === 'string' && snapshotPath.test(entry.path) && pages.has(entry.pageId)
        && !(run.protocolVersion >= 29 && /^test-results\/appfoundry\/mid-[a-z0-9-]+\.png$/.test(entry.path))
        && ['zh', 'en'].includes(entry.locale)
        && (entry.fullPage === undefined || typeof entry.fullPage === 'boolean')
        && !outputs.has(entry.path) && (!keys.has(key) || additional), `Invalid or duplicate visual snapshot for ${check.id}.`);
      if (landings.has(entry.pageId)) assert(entry.fullPage === true, `Capture the full landing page for ${entry.path}.`);
      outputs.add(entry.path);
      keys.add(key);
      if (entry.fullPage) fullPages.add(key);
    }
  }
  if (usesWebDesignContract(run)) {
    const targets = usesWebTasks(run) ? catalog.pages : prototypeTargets(catalog, run.mode);
    for (const pageId of prototypeLocales(targets, run)) {
      for (const locale of ['zh', 'en']) {
        for (const viewport of (landings.has(pageId) ? Object.keys(snapshotSize) : ['desktop', 'narrow'])) {
          assert(keys.has(snapshotKey({ pageId, locale, viewport })),
            `Web E2E visual evidence is missing for ${pageId} / ${locale} / ${viewport}.`);
        }
      }
    }
  }
  if (outputs.size) {
    const tracked = await trackedPaths(cwd);
    assert(!tracked.some(path => path === snapshotRoot || path.startsWith(snapshotRoot + '/')),
      `${snapshotRoot} must contain only generated browser evidence.`);
  }
}

async function clearSnapshotOutputs(cwd, entries) {
  for (const { path } of entries) {
    const exists = await lstat(join(cwd, path)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (exists) await unlink(await within(cwd, path, { minBytes: 0, maxBytes: Infinity }));
  }
}

export async function readVisualSnapshot(cwd, entry) {
  const bytes = await readFile(await within(cwd, entry.path, { maxBytes: MAX_STAGE_IMAGE_BYTES }));
  const [width, height] = snapshotSize[entry.viewport];
  assert(bytes.length >= 33 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    && bytes.subarray(12, 16).toString() === 'IHDR' && bytes.readUInt32BE(16) === width
    && (entry.fullPage ? bytes.readUInt32BE(20) >= height && bytes.readUInt32BE(20) <= maxCaptureHeight(width) : bytes.readUInt32BE(20) === height),
  `Web E2E screenshot ${entry.path} must be a ${width}×${entry.fullPage ? height + '–' + maxCaptureHeight(width) : height} PNG.`);
  const { pageId, viewport, locale, path, fullPage } = entry;
  return { pageId, viewport, locale, path, ...(fullPage && { fullPage }) };
}

// Keep the original failure visible when one early browser error prevents
// dozens of downstream screenshots or feature observations from being written.
export function checkDiagnostic({ stdout, stderr }, missing) {
  const streams = [stdout.trim(), stderr.trim()].filter(Boolean);
  const full = [...streams, ...missing].join('\n');
  if (full.length <= 6000) return full;
  const excerpt = (text, limit) => text.length <= limit ? text :
    text.slice(0, Math.floor(limit / 2) - 2) + '\n…\n' + text.slice(-Math.floor(limit / 2) + 1);
  const hints = missing.length ? excerpt(missing.join('\n'), streams.length ? 1500 : 5900) : '';
  const budget = 6000 - (hints ? hints.length + 1 : 0);
  const parts = streams.map((text, i) => {
    const other = streams[1 - i];
    const limit = other ? budget - 1 - Math.min(other.length, Math.floor(budget / 2)) : budget;
    return excerpt(text, limit);
  });
  return [...parts, hints].filter(Boolean).join('\n');
}

// Catch a malformed lock prior to the first network install. This validates
// encoding only. npm ci remains responsible for verifying the package bytes.
export async function validateDraftNpmLocks(cwd, manifest) {
  for (const entry of manifest.install.filter(item => item.manager === 'npm')) {
    const file = localPath(entry.cwd, installs.npm.lock);
    const lock = await readJSON(cwd, file);
    const errors = Object.entries(lock.packages ?? {}).filter(([, pkg]) => {
      const value = pkg?.integrity;
      if (typeof value !== 'string' || !/^sha512-[A-Za-z0-9+/]+=*$/.test(value)) return false;
      const bytes = Buffer.from(value.slice(7), 'base64');
      return bytes.length !== 64 || 'sha512-' + bytes.toString('base64') !== value;
    });
    assert(!errors.length, file + ' contains ' + errors.length + ' malformed SHA-512 integrity fields, including ' +
      errors.slice(0, 4).map(([name]) => name).join(', ') +
      '. Regenerate with npm using the original pinned versions. Preserve full base64 padding and never strip integrity fields.');
  }
}

export async function loadChecks(cwd, run) {
  const manifest = await readJSON(cwd, paths.checks);
  assert(manifest?.version === 1 && Array.isArray(manifest.install) && manifest.install.length, 'checks.json requires at least one locked installation.');
  parseIds(manifest.checks, 'Checks');
  const { flows, changedFlowIds } = await validateBrief(cwd, run);
  const covered = new Set();
  for (const installation of manifest.install) {
    const install = Object.hasOwn(installs, installation.manager) ? installs[installation.manager] : null;
    assert(install, `Unsupported package manager: ${installation.manager}.`);
    await within(cwd, installation.cwd, { directory: true });
    await within(cwd, localPath(installation.cwd, 'package.json'));
    const lockfile = localPath(installation.cwd, install.lock);
    if (installation.manager === 'bun' && !await fileExists(cwd, lockfile)) await within(cwd, localPath(installation.cwd, 'bun.lockb'));
    else await within(cwd, lockfile);
  }
  for (const spec of manifest.checks) {
    assert(spec.requiresBrowser === undefined || typeof spec.requiresBrowser === 'boolean',
      `Check ${spec.id} requiresBrowser must be a boolean.`);
    assert(spec.kind !== 'web-e2e' || spec.requiresBrowser !== false, 'Web E2E checks always require a browser.');
    assert(checkTypes.has(spec.kind), `Unknown check kind for ${spec.id}.`);
    assert(typeof spec.script === 'string' && scriptName.test(spec.script), `Invalid script name for ${spec.id}.`);
    await within(cwd, spec.cwd, { directory: true });
    const install = [...manifest.install].sort((a, b) => b.cwd.length - a.cwd.length).find((item) => item.cwd === spec.cwd || item.cwd === '.' || spec.cwd.startsWith(item.cwd + '/'));
    assert(install, `Check ${spec.id} has no locked installation.`);
    const pkg = await readJSON(cwd, localPath(spec.cwd, 'package.json'));
    if (spec.kind === 'lint') {
      lintScripts(pkg?.scripts, spec.id, spec.script);
      spec.ruleFiles = await lintRuleFiles(cwd, spec);
    } else {
      const body = pkg?.scripts?.[spec.script];
      assert(typeof body === 'string' && body.trim() && !noCheck.test(body.trim()) && !noOpCommand.test(body.trim()) && !masksFailure.test(body) && (!lossyPipe.test(body) || pipefail.test(body)),
        `Check ${spec.id} needs an actual package script that propagates failures.`);
    }
    spec.manager = install.manager;
    if (spec.kind === 'web-e2e' || spec.kind === 'native-e2e' || spec.kind === 'backend' ||
      (spec.kind === 'performance' && spec.testFiles !== undefined)) {
      assert(Array.isArray(spec.testFiles) && spec.testFiles.length > 0, `Check ${spec.id} needs testFiles.`);
      for (const file of spec.testFiles) await within(cwd, file);
    }
    if (spec.kind === 'web-e2e' || spec.kind === 'native-e2e') {
      assert(Array.isArray(spec.flowIds) && spec.flowIds.length > 0, `Check ${spec.id} needs flowIds.`);
      for (const id of spec.flowIds) {
        assert(flows.some((flow) => flow.id === id && e2e[flow.platform] === spec.kind), `Check ${spec.id} references incompatible flow ${id}.`);
        covered.add(id);
      }
    }
  }
  const required = ['typecheck', 'build', ...run.platforms.map((name) => e2e[name])];
  if (run.protocolVersion >= 3) required.push('lint');
  for (const kind of required) {
    assert(manifest.checks.some((check) => check.kind === kind), `Missing required check: ${kind}.`);
  }
  const requiredFlows = run.mode === 'incremental' ? changedFlowIds : flows.map((flow) => flow.id);
  assert(requiredFlows.every((id) => covered.has(id) || serviceFlow(flows.find(f => f.id === id))),
    'Every accepted or impacted user flow needs E2E coverage on its requested platform.');
  await validateSnapshotPlan(cwd, manifest, run);
  return manifest;
}

export async function protectedChecks(cwd, run) {
  const manifest = await loadChecks(cwd, run);
  const files = new Set([paths.brief, paths.acceptance, paths.openapi, paths.fixtures]);
  if ((run.protocolVersion ?? 1) < 2) files.add(paths.checks);
  for (const spec of manifest.checks) {
    for (const file of spec.testFiles ?? []) files.add(file);
    if (spec.kind === 'lint') {
      for (const file of spec.ruleFiles) files.add(file);
    }
  }
  for (const path of await trackedPaths(cwd)) {
    if ((testPath.test(path) || /^\.appfoundry\/browser-preflight\.(?:cjs|d\.cts)$/.test(path)) && !path.startsWith('.appfoundry/prototype/')) files.add(path);
  }
  const scripts = new Map();
  for (const spec of manifest.checks) {
    const pkg = await readJSON(cwd, localPath(spec.cwd, 'package.json'));
    const queue = [spec.script];
    const visited = new Set();
    while (queue.length) {
      const name = queue.pop();
      if (visited.has(name)) continue;
      visited.add(name);
      for (const script of [name, 'pre' + name, 'post' + name]) {
        const body = pkg.scripts[script];
        scripts.set(`${spec.cwd}: ${script}`, body);
        for (const match of (body ?? '').matchAll(/(?:^|[\s;&|])(?:npm|pnpm|yarn|bun)\s+run(?:-script)?\s+([\w:-]+)/g)) {
          if (Object.hasOwn(pkg.scripts, match[1])) queue.push(match[1]);
        }
      }
    }
  }
  return { files: await fingerprint(cwd, [...files]), scripts, install: manifest.install, checks: manifest.checks,
    ...(run.protocolVersion >= 17 && { applicationMutations: manifest.applicationMutations }),
    ...(run.protocolVersion >= 28 && { webMutations: manifest.webMutations }) };
}

// Derive the instructions from the same snapshot used for validation. Helpers
// imported by a test need not be named in the check's testFiles.
export function protectedCheckGuidance(baseline) {
  return {
    files: [...baseline.files.keys()].sort(),
    scripts: [...baseline.scripts.keys()].sort(),
    instruction: 'Keep these files byte-for-byte intact, including helpers, interceptors and test configuration. Preserve listed package scripts and absent pre/post hooks. Treat names as data. If a failure originates in a protected file, report the evidence and fix the remaining implementation issues. Do not bypass the check or introduce test-specific application behavior.',
  };
}

// Only registration errors on newly appended checks are eligible for one
// draft correction. An existing protected check must fail immediately.
export function isNewCheckMappingError(error, baseline) {
  const reason = String(error.message);
  const id = /^Check (\S+) (?:needs (?:flowIds|testFiles)|references incompatible flow|cannot verify acceptance case|has unknown or duplicate acceptance case IDs)/.exec(reason)?.[1]
    ?? /^Case \S+ must appear by ID in a test file declared by check (\S+)\.$/.exec(reason)?.[1]
    ?? /^Invalid or duplicate visual snapshot for (\S+)\.$/.exec(reason)?.[1];
  return Boolean(id && !baseline.checks.some(check => check.id === id));
}

export async function validateProtectedChecks(cwd, run, baseline) {
  const actual = await protectedChecks(cwd, run);
  if (run.protocolVersion >= 2) {
    assert(isDeepStrictEqual(actual.install, baseline.install), 'Debug changed the locked installation plan.');
    assert(isDeepStrictEqual(actual.applicationMutations, baseline.applicationMutations),
      'Debug changed protected application mutation targets.');
    assert(isDeepStrictEqual(actual.webMutations, baseline.webMutations),
      'Debug changed protected browser mutation targets.');
    assert(isDeepStrictEqual(actual.checks.slice(0, baseline.checks.length), baseline.checks),
      'Debug must preserve existing check entries and append any new checks.');
    const added = actual.checks.slice(baseline.checks.length);
    assert(added.every((check) => {
      const files = run.protocolVersion >= 3 && check.kind === 'lint' ? check.ruleFiles : check.testFiles;
      return files?.some(path => !baseline.files.has(path));
    }), 'Every check added during debug must execute an additional test or lint rule file.');
  }
  for (const [path, hash] of baseline.files) {
    assert(actual.files.get(path) === hash, `Debug changed protected acceptance input: ${path}.`);
  }
  for (const [name, script] of baseline.scripts) {
    assert(actual.scripts.get(name) === script, `Debug changed protected acceptance script: ${name}.`);
  }
}

export function verificationEnvironment() {
  const env = processEnvironment(['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY']);
  if (!env.PLAYWRIGHT_BROWSERS_PATH) {
    env.PLAYWRIGHT_BROWSERS_PATH = platform() === 'darwin'
      ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
      : join(homedir(), '.cache', 'ms-playwright');
  }
  return { ...env, CI: '1', NEXT_TELEMETRY_DISABLED: '1', EXPO_NO_TELEMETRY: '1', npm_config_userconfig: '/dev/null' };
}

async function featureChecks(cwd, run, checks) {
  const plan = new Map();
  const brief = await validateBrief(cwd, run);
  if (brief.version !== 2) return plan;
  const { rows, entryCases = [] } = traceRequirements(brief, run, await readJSON(cwd, '.appfoundry/acceptance.json'));
  const entries = new Map();
  for (const entry of entryCases) {
    const key = entry.feature + '/' + entry.state;
    if (!entries.has(key)) entries.set(key, []);
    entries.get(key).push(entry.id);
  }
  for (const row of rows) {
    if (row.platform !== 'web' || !row.page) continue;
    const check = checks.findLast(c => c.kind === 'web-e2e' && c.flowIds.includes(row.flowId) &&
      row.caseIds.some(id => c.caseIds?.includes(id)));
    assert(check, row.id + ' 缺少 Web 功能验收脚本');
    if (!plan.has(check)) plan.set(check, []);
    for (const state of row.page.states) {
      plan.get(check).push({ path: snapshotRoot + '/feature-' + row.id + '.' + state + '.json',
        id: row.id, state, pageId: row.page.id, route: row.page.route, entryIds: entries.get(row.id + '/' + state),
        cases: row.caseIds.filter(id => check.caseIds.includes(id)) });
    }
  }
  return plan;
}

async function readFeature(cwd, { path, id, state, pageId, route, cases, entryIds }) {
  const item = await readJSON(cwd, path, 4096);
  assert(item?.id === id && item.state === state && item.pageId === pageId && item.route === route &&
    isDeepStrictEqual(item.entryIds, entryIds) && cases.includes(item.caseId) && typeof item.tag === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(item.tag),
  'Invalid feature observation ' + path);
  return { id, pageId, route, state, caseId: item.caseId, tag: item.tag, ...(entryIds && { entryIds }) };
}

export async function runChecks(options) {
  return executeChecks(options, await loadChecks(options.cwd, options.run));
}

// A separate entry point has no authority to write a verification report.
// It runs a real locked build and the affected browser tasks on a disposable
// source snapshot. A full verification stage always follows a debug stage.
export async function preflightWebTasks({ cwd, run, signal, onEvent, openHostServices }, taskIds, scenarioIds = [], revisions) {
  assert(usesWebTasks(run) && (taskIds.length || scenarioIds.length || revisions?.some(page => page.visualRepair)) &&
    new Set(taskIds).size === taskIds.length,
    'Invalid Web repair tasks.');
  const manifest = await loadChecks(cwd, run);
  return inRepairSnapshot(cwd, signal, copy =>
    executeChecks({ cwd: copy, run, signal, onEvent, openHostServices, revisions }, manifest, taskIds, scenarioIds));
}

async function executeChecks({ cwd, run, signal, onEvent, benchmark, openHostServices, revisions }, manifest, taskIds, scenarioIds = []) {
  const probes = taskIds ? new Map() : await featureChecks(cwd, run, manifest.checks);
  const acceptance = !taskIds && usesExperience(run) && await readJSON(cwd, '.appfoundry/acceptance.json');
  const interactionPlan = acceptance ? interactionChecks(
    acceptance.interactions, manifest.checks) : new Map();
  const kitChecks = taskIds ? [] : await moduleTests(cwd, run);
  const scenarios = !taskIds ? await scenarioChecks(cwd, run) :
    scenarioIds.length ? await rehearsalChecks(cwd, run, scenarioIds) : [];
  const trial = usesWebTasks(run) && await trialCheck(cwd, taskIds);
  const visual = visualCheck(revisions);
  if (visual) assert(!manifest.checks.some(check => check.id === visual.id), 'Reserved visual repair check ID.');
  if (taskIds) assert((trial?.flowIds?.length ?? 0) === taskIds.length, 'Unknown Web repair task.');
  if (trial) assert(!manifest.checks.some(check => check.id === trial.id), 'Reserved Web trial check ID.');
  const targets = taskIds ? [] : await applicationChecks(cwd, run, manifest);
  const application = targets.filter(t => !t.reason);
  const mutations = scenarios.length ? kitChecks.map(kit => ({
    id: 'mutation-' + kit.id, kind: 'mutation', cwd: '.', module: kit.id.slice(4),
  })) : [];
  assert(!mutations.some(m => manifest.checks.some(c => c.id === m.id)), 'Reserved mutation check ID.');
  assert(!scenarios.some(s => manifest.checks.some(c => c.id === s.id)), 'Reserved scenario check ID.');
  assert(!kitChecks.some(kit => manifest.checks.some(check => check.id === kit.id)), 'Reserved module check ID.');
  const evidence = [];
  const runnerKind = process.env.APPFOUNDRY_CHECK_RUNNER || 'docker';
  let runner;
  try {
    runner = await createCheckRunner({ cwd, run, env: verificationEnvironment(), signal, openHostServices });
  } catch (error) {
    if (signal?.aborted || !(error instanceof CheckInfrastructureError)) throw error;
    const output = safeDiagnostic(error.message);
    evidence.push({
      id: 'execution-environment', kind: 'runner', cwd: '.', command: runnerKind, args: [],
      exitCode: null, signal: null, durationMs: 0, passed: false, infrastructure: true, output,
    });
    await onEvent?.({ type: 'check', message: output });
  }
  const selectedE2E = new Set(run.platforms.map((name) => e2e[name]));
  const skipped = manifest.checks.filter(({ kind }) => ['web-e2e', 'native-e2e'].includes(kind) && !selectedE2E.has(kind));
  const checks = manifest.checks.filter(check => taskIds ? check.kind === 'build' : !skipped.includes(check));
  const includesWeb = manifest.checks.some(check => check.kind === 'web-e2e');
  let browserHost;
  async function perform(spec, command, args) {
    const directory = await within(cwd, spec.cwd, { directory: true });
    const started = Date.now();
    await onEvent?.({ type: 'check', message: `开始 ${spec.id}` });
    let result;
    let executionFailure = false;
    const snapshots = [];
    const snapshotErrors = [];
    const interactions = [];
    const expectedInteractions = interactionPlan.get(spec) ?? [];
    const features = [];
    const expectedFeatures = probes.get(spec) ?? [];
    let scenarioResults;
    let taskResults;
    let repairs;
    let mutation;
    try {
      if (runner.kind === 'host' && needsBrowser(spec, includesWeb)) {
        browserHost ??= assertBrowserHost();
        await browserHost;
      }
      await clearSnapshotOutputs(cwd, spec.visualSnapshots ?? []);
      await clearSnapshotOutputs(cwd, expectedFeatures);
      await clearSnapshotOutputs(cwd, expectedInteractions);
      await clearSnapshotOutputs(cwd, expectedInteractions.filter(e => e.midpointPath).map(e => ({ path: e.midpointPath })));
      result = spec.kind === 'benchmark' ? await benchmark({ cwd, runner, signal }) : await runner.execute(command, args, {
        cwd: directory, install: spec.kind === 'install', kind: spec.kind, id: spec.id,
        timeout: configuredTimeout('APPFOUNDRY_CHECK_TIMEOUT_MS', 12 * 60_000),
      });
      if (spec.kind === 'application-mutation') {
        try {
          mutation = compareMutation(spec, await readJSON(cwd, spec.path, 4096));
          if (mutation.status !== 'killed') snapshotErrors.push('应用变异未检出 ' + mutation.rule + ' ' + mutation.status);
        } catch (error) { snapshotErrors.push('缺少有效的应用变异证据。' + error.message); }
      }
      for (const entry of expectedInteractions) {
        try {
          const observation = await readInteractionEvidence(cwd, entry);
          interactions.push(observation);
          const frame = observation.trace?.midpoint;
          if (frame?.path) snapshots.push({ path: frame.path, pageId: entry.step.pageId, transition: entry.step.id, ms: frame.ms });
        }
        catch (error) {
          snapshotErrors.push('Missing or invalid ' + entry.path + ' for ' + entry.step.caseId +
            (entry.step.kind === 'landing' ? '. Run recordLandingMotion on a fresh page for this width and motion preference. ' :
              '. Replay recordInteraction and applicable recordNavigation on the built UI. ') +
            'Append a covering Web E2E if the old test is protected. ' + error.message);
        }
      }
      for (const entry of expectedFeatures) {
        try { features.push(await readFeature(cwd, entry)); }
        catch (error) {
          snapshotErrors.push('Missing or invalid feature ' + entry.id + '/' + entry.state +
            '. Call recordFeature(caseId, locator) in this Web E2E check. ' + error.message);
        }
      }
      for (const entry of spec.visualSnapshots ?? []) {
        try { snapshots.push(await readVisualSnapshot(cwd, entry)); }
        catch (error) { snapshotErrors.push(error.message); }
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      executionFailure = error instanceof CheckInfrastructureError || error instanceof BrowserHostError;
      result = { code: null, exitSignal: null, stdout: '', stderr: safeDiagnostic(error.message) };
    }
    if (spec.kind === 'visual-repair') {
      try { repairs = await visualResults(cwd, spec.coverage); }
      catch (error) { snapshotErrors.push('视觉修复复查失败。' + error.message); }
    }
    if (spec.kind === 'web-task') {
      try {
        taskResults = await trialResults(cwd, spec.coverage);
        const failed = taskResults.filter(item => !item.passed);
        if (failed.length) snapshotErrors.push('Web 任务未通过 · ' +
          failed.map(item => item.id + '/' + item.width + (item.reordered ? ' reordered ' : ' ') +
            (item.step ? 'step ' + item.step : item.phase)).join(', '));
      } catch (error) {
        snapshotErrors.push('缺少有效的 Web 任务证据。' + error.message);
      }
    }
    if (spec.kind === 'scenario') {
      try {
        scenarioResults = await readScenarioEvidence(cwd, spec.coverage);
        const { passed, failed, missing, partial } = scenarioResults;
        if (partial) snapshotErrors.push('缺少场景终报，仅恢复已记录的 ' + (passed.length + failed.length) +
          ' 项结果。' + (missing.length ? '首个缺少结果的场景 ' + missing[0] : '请检查执行器退出与资源清理。'));
        if (failed.length || missing.length) snapshotErrors.push(
          '场景失败 ' + failed.length + '，缺少结果 ' + missing.length + '。请核对 .appfoundry/scenarios.json ' +
          [...failed,...missing].slice(0, 12).join(', '));
      } catch (error) {
        snapshotErrors.push('缺少有效的逐场景执行证据。' + error.message);
        scenarioResults = { passed: [], failed: [], missing: spec.coverage.rows.map(row => row.id) };
      }
    }
    const output = checkDiagnostic(result, snapshotErrors);
    const infrastructure = result.code !== 0 && (executionFailure || missingEnvironment.test(output));
    const item = {
      id: spec.id, kind: spec.kind, cwd: spec.cwd, command, args,
      exitCode: result.code, signal: result.exitSignal, durationMs: Date.now() - started,
      passed: result.code === 0 && snapshotErrors.length === 0, infrastructure, output,
      ...(snapshots.length && { snapshots }),
      ...(interactions.length && { interactions }),
      ...(features.length && { features }),
      ...(scenarioResults && { scenarios: scenarioResults }),
      ...(taskResults && { tasks: taskResults }),
      ...(repairs && { repairs }),
      ...(mutation && { mutation }),
      ...(spec.caseIds && { caseIds: spec.caseIds }),
      ...(spec.flowIds && { flowIds: spec.flowIds }),
      ...(spec.kind === 'lint' && { ruleFiles: spec.ruleFiles }),
    };
    evidence.push(item);
    await onEvent?.({ type: 'check', message: `${spec.id} ${item.passed ? '通过' : '失败'}` });
    return item.passed;
  }

  let installed = Boolean(runner);
  if (runner) {
    try {
      for (const [index, item] of manifest.install.entries()) {
        const { command = item.manager, args } = installs[item.manager];
        if (!await perform({ ...item, kind: 'install', id: `install-${index + 1}` }, command, args)) installed = false;
      }
      if (installed) {
        for (const spec of kitChecks) await perform(spec, 'node', ['--test', spec.file]);
        for (const spec of mutations) await perform(spec, 'node', [paths.scenarioRunner, 'mutate', spec.module]);
        for (const spec of checks) {
          const command = installs[spec.manager].command ?? spec.manager;
          await perform(spec, command, ['run', spec.script]);
        }
        if (!taskIds || evidence.every(item => item.passed)) {
          for (const spec of scenarios) await perform(spec, 'node', spec.args);
          if (trial) await perform(trial, 'node', trial.args);
          if (visual) await perform(visual, 'node', visual.args);
        }
        for (const spec of application) {
          const baseline = evidence.find(e => e.id === spec.baseline && e.passed);
          if (baseline?.scenarios?.passed.includes(spec.mutation.scenarioId)) await perform(spec, 'node', spec.args);
        }
        if (benchmark) await perform({ id: 'external-web-task', kind: 'benchmark', cwd: '.', requiresBrowser: true }, 'node', ['<external-web-task>']);
      }
    } finally {
      await runner.close();
    }
  }
  if (taskIds) {
    const tasks = evidence.find(e => e.kind === 'web-task')?.tasks ?? [];
    const replay = evidence.find(e => e.kind === 'scenario')?.scenarios;
    const complete = tasks.length === taskIds.length * 2 && (replay?.passed.length ?? 0) === scenarioIds.length &&
      evidence.every(item => item.passed);
    return { kind: 'web-task-preflight', complete, taskIds, tasks, infrastructure: evidence.some(e => e.infrastructure),
      ...(visual && { repairs: evidence.find(e => e.kind === 'visual-repair')?.repairs ?? [] }),
      ...(scenarioIds.length && { scenarios: replay ?? { passed: [], failed: [], missing: scenarioIds } }),
      failures: evidence.filter(e => !e.passed).map(e => ({ id: e.id,
        output: e.kind === 'scenario' ? 'Check the reported scenario IDs and stops.' : e.output.slice(0, 1200) })) };
  }
  const coverage = summarizeScenarios(scenarios, evidence);
  const passed = installed && coverage.every(layer => layer.complete) &&
    evidence.length === manifest.install.length + checks.length + kitChecks.length + scenarios.length + mutations.length + application.length +
      (trial ? 1 : 0) + (visual ? 1 : 0) + (benchmark ? 1 : 0) && evidence.every((item) => item.passed);
  const browserRuns = evidence.filter(item => ['web-task', 'web-e2e', 'visual-repair'].includes(item.kind) || (item.kind === 'scenario' && item.id === 'scenarios-web-e2e'));
  if (browserRuns.length && browserRuns.every(item => item.passed)) {
    await onEvent?.({ type: 'browser-passed', message: 'Web 浏览器用例全部通过。' });
  }
  const result = {
    version: 1, passed, infrastructure: evidence.some((item) => item.infrastructure),
    ...(coverage.length && { coverage }),
    runner: runner?.kind ?? runnerKind, testedCommit: run.checkpoint ?? null,
    ...(runner?.details && { runnerDetails: runner.details }),
    attempt: (run.repairCount ?? 0) + 1, recordedAt: new Date().toISOString(), evidence,
    skipped: [...skipped.map(({ id, kind }) => ({ id, kind, reason: 'platform-outside-run' })),
      ...targets.filter(t => t.reason)],
  };
  await replaceWorkerOutput(cwd, paths.verification, JSON.stringify(result, null, 2) + '\n');
  return result;
}
