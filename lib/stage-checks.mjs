import { homedir, platform } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { join, posix } from 'node:path';
import { assertBrowserHost, BrowserHostError } from './browser-host.mjs';
import { CheckInfrastructureError, createCheckRunner } from './check-runner.mjs';
import { configuredTimeout, processEnvironment, safeDiagnostic } from './codex.mjs';
import { assert, fileExists, fingerprint, parseIds, paths, readJSON, replaceWorkerOutput, trackedPaths, within } from './stage-files.mjs';
import { validateBrief } from './stage-validation.mjs';

const installs = {
  npm: { args: ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], lock: 'package-lock.json' },
  pnpm: { args: ['install', '--frozen-lockfile', '--ignore-scripts'], lock: 'pnpm-lock.yaml' },
  yarn: { args: ['install', '--frozen-lockfile', '--ignore-scripts'], lock: 'yarn.lock' },
  'yarn-modern': { args: ['install', '--immutable', '--mode=skip-build'], lock: 'yarn.lock', command: 'yarn' },
  bun: { args: ['install', '--frozen-lockfile', '--ignore-scripts'], lock: 'bun.lock' },
};

const checkTypes = new Set(['typecheck', 'build', 'web-e2e', 'native-e2e', 'backend', 'lint', 'performance']);
const e2e = { web: 'web-e2e', mobile: 'native-e2e' };
const missingEnvironment = /spawn .* ENOENT|Executable doesn.t exist at .*playwright|Please run the following command to download new browsers|No (?:connected|available) devices|no devices\/emulators found|no booted simulators|neither ANDROID_HOME nor ANDROID_SDK_ROOT|JAVA_HOME is not set|(?:maestro|adb|xcrun): (?:command )?not found|EAI_AGAIN|ENOTFOUND.*(?:npm|registry)|network request.*failed|Cannot connect to the Docker daemon/i;
const testPath = /(^|\/)(tests?|__tests__|e2e|playwright|maestro)(\/|$)|\.(spec|test)\.[^.]+$/i;
const scriptName = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/;
const noCheck = /^(true|echo\b|exit \s*0\b)|--pass-with-no-tests|--passWithNoTests|\|\|\s*(?:true|exit \s*0)\b/i;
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
    assert(checkTypes.has(spec.kind), `Unknown check kind for ${spec.id}.`);
    assert(typeof spec.script === 'string' && scriptName.test(spec.script), `Invalid script name for ${spec.id}.`);
    await within(cwd, spec.cwd, { directory: true });
    const install = manifest.install.find((item) => item.cwd === spec.cwd || item.cwd === '.' || spec.cwd.startsWith(item.cwd + '/'));
    assert(install, `Check ${spec.id} has no locked installation.`);
    const pkg = await readJSON(cwd, localPath(spec.cwd, 'package.json'));
    if (spec.kind === 'lint') {
      lintScripts(pkg?.scripts, spec.id, spec.script);
      spec.ruleFiles = await lintRuleFiles(cwd, spec);
    } else {
      const body = pkg?.scripts?.[spec.script];
      assert(typeof body === 'string' && body.trim() && !noCheck.test(body.trim()),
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
  assert(requiredFlows.every((id) => covered.has(id)), 'Every accepted or impacted user flow needs E2E coverage on its requested platform.');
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
    if (testPath.test(path) && !path.startsWith('.appfoundry/prototype/')) files.add(path);
  }
  const scripts = new Map();
  for (const spec of manifest.checks) {
    const pkg = await readJSON(cwd, localPath(spec.cwd, 'package.json'));
    const protectedScripts = spec.kind === 'lint' ? lintScripts(pkg.scripts, spec.id, spec.script) : [spec.script];
    for (const name of protectedScripts) {
      for (const script of [name, 'pre' + name, 'post' + name]) {
        scripts.set(`${spec.cwd}: ${script}`, pkg.scripts[script]);
      }
    }
  }
  return { files: await fingerprint(cwd, [...files]), scripts, install: manifest.install, checks: manifest.checks };
}

export async function validateProtectedChecks(cwd, run, baseline) {
  const actual = await protectedChecks(cwd, run);
  if (run.protocolVersion >= 2) {
    assert(isDeepStrictEqual(actual.install, baseline.install), 'Debug changed the locked installation plan.');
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

function verificationEnvironment() {
  const env = processEnvironment(['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY']);
  if (!env.PLAYWRIGHT_BROWSERS_PATH) {
    env.PLAYWRIGHT_BROWSERS_PATH = platform() === 'darwin'
      ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
      : join(homedir(), '.cache', 'ms-playwright');
  }
  return { ...env, CI: '1', NEXT_TELEMETRY_DISABLED: '1', EXPO_NO_TELEMETRY: '1', npm_config_userconfig: '/dev/null' };
}

export async function runChecks({ cwd, run, signal, onEvent, landingCaptureDir }) {
  const manifest = await loadChecks(cwd, run);
  const evidence = [];
  const runnerKind = process.env.APPFOUNDRY_CHECK_RUNNER || 'host';
  let runner;
  try {
    if (runnerKind === 'host' && run.platforms.includes('web')) await assertBrowserHost();
    runner = await createCheckRunner({ cwd, run, env: verificationEnvironment(), signal });
  } catch (error) {
    if (signal?.aborted || !(error instanceof CheckInfrastructureError || error instanceof BrowserHostError)) throw error;
    const output = safeDiagnostic(error.message);
    evidence.push({
      id: 'execution-environment', kind: 'runner', cwd: '.', command: runnerKind, args: [],
      exitCode: null, signal: null, durationMs: 0, passed: false, infrastructure: true, output,
    });
    await onEvent?.({ type: 'check', message: output });
  }
  const selectedE2E = new Set(run.platforms.map((name) => e2e[name]));
  const skipped = manifest.checks.filter(({ kind }) => ['web-e2e', 'native-e2e'].includes(kind) && !selectedE2E.has(kind));
  const checks = manifest.checks.filter((check) => !skipped.includes(check));
  async function perform(spec, command, args) {
    const directory = await within(cwd, spec.cwd, { directory: true });
    const started = Date.now();
    await onEvent?.({ type: 'check', message: `开始 ${spec.id}` });
    let result;
    let executionFailure = false;
    try {
      result = await runner.execute(command, args, {
        cwd: directory,
        ...(spec.kind === 'web-e2e' && landingCaptureDir && { landingCaptureDir }),
        timeout: configuredTimeout('APPFOUNDRY_CHECK_TIMEOUT_MS', 12 * 60_000),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      executionFailure = error instanceof CheckInfrastructureError;
      result = { code: null, exitSignal: null, stdout: '', stderr: safeDiagnostic(error.message) };
    }
    const output = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n').slice(-6_000);
    const infrastructure = result.code !== 0 && (executionFailure || missingEnvironment.test(output));
    const item = {
      id: spec.id, kind: spec.kind, cwd: spec.cwd, command, args,
      exitCode: result.code, signal: result.exitSignal, durationMs: Date.now() - started,
      passed: result.code === 0, infrastructure, output,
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
        for (const spec of checks) {
          const command = installs[spec.manager].command ?? spec.manager;
          await perform(spec, command, ['run', spec.script]);
        }
      }
    } finally {
      await runner.close();
    }
  }
  const passed = installed && evidence.length === manifest.install.length + checks.length && evidence.every((item) => item.passed);
  const result = {
    version: 1, passed, infrastructure: evidence.some((item) => item.infrastructure),
    runner: runner?.kind ?? runnerKind, testedCommit: run.checkpoint ?? null,
    ...(runner?.details && { runnerDetails: runner.details }),
    attempt: (run.repairCount ?? 0) + 1, recordedAt: new Date().toISOString(), evidence,
    skipped: skipped.map(({ id, kind }) => ({ id, kind, reason: 'platform-outside-run' })),
  };
  await replaceWorkerOutput(cwd, paths.verification, JSON.stringify(result, null, 2) + '\n');
  return result;
}
