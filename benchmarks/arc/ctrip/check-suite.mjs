// Diagnostic replay for a trusted, built candidate with isolated services.
// No user application files or frozen inputs are overwritten.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scenarioChecks, readScenarioEvidence } from '../../../lib/scenario-checks.mjs';
import { sealScenarios } from '../../../lib/scenario-plan.mjs';
import { digest } from '../../../lib/scenario-runner.mjs';
import { ctripAcceptance, studyIds } from './acceptance.mjs';

export function preserveScenarios(original, supplemental) {
  const paths = new Set(studyIds);
  const { runId: previous, scenarios, ...metadata } = original;
  const { runId, scenarios: expanded, ...next } = supplemental;
  assert(previous && runId && previous !== runId, 'Use a separate replay identity');
  assert.deepEqual(next, metadata, 'The business decision table or other plan metadata changed');
  const kept = [];
  const ids = new Set();
  for (const row of expanded) {
    assert(!ids.has(row.id), 'Duplicate scenario ' + row.id);
    ids.add(row.id);
    if (row.input.event !== 'web-journey' || !paths.delete(row.input.journey.id)) kept.push(row);
  }
  assert.equal(paths.size, 0, 'Missing supplemental Web journey');
  assert.deepEqual(kept, scenarios, 'The original scenario identities, inputs, order or expectations changed');
}

async function prepare(root, dir, study) {
  const read = async name => JSON.parse(await readFile(join(root, '.appfoundry', name + '.json'), 'utf8'));
  assert.deepEqual(await read('brief'), study.original, 'The original Ctrip input changed');
  const original = await read('scenarios');
  const acceptance = await read('acceptance'), architecture = await read('architecture');
  const { run, brief, requirements, plan } = study.compile(acceptance, { bindings: architecture.moduleBindings });
  preserveScenarios(original, plan);
  // The fresh directory lives under the candidate to use its locked
  // dependencies. Copy the built app and tests, never an environment file.
  for (const name of ['package.json', 'apps', 'tests', 'appfoundry-kit']) {
    await cp(join(root, name), join(dir, name), { recursive: true, filter: file =>
      !/^(?:test-results|playwright-report|\.env(?:\..*)?)$/.test(basename(file)) });
  }
  // Preserve every original adapter export. In this temporary checkout only,
  // dispatch the three new signed-in setup states to the same fixture helper
  // used for viewport replays. The sealed worker still owns all assertions.
  const adapters = join(dir, 'tests/appfoundry');
  const adapter = join(adapters, 'web-e2e.mjs');
  const originalAdapter = join(adapters, 'original-web-e2e.mjs');
  await rename(adapter, originalAdapter);
  await copyFile(new URL('./history-session.mjs', import.meta.url), join(adapters, 'history-session.mjs'));
  await writeFile(adapter, `import { fileURLToPath } from 'node:url';
import { historySessions } from './history-session.mjs';
import * as original from './original-web-e2e.mjs';
export * from './original-web-e2e.mjs';
export const openJourney = historySessions(fileURLToPath(new URL('../../', import.meta.url)), original);
`);
  const work = join(dir, '.appfoundry');
  await mkdir(work);
  for (const name of ['acceptance.json', 'openapi.json', 'browser-preflight.cjs', 'pages.json', 'diagnostic-request.mjs']) {
    try {
      await copyFile(join(root, '.appfoundry', name), join(work, name));
    } catch (error) {
      if (error.code !== 'ENOENT' || name !== 'diagnostic-request.mjs') throw error;
    }
  }
  await copyFile(new URL('../../../lib/feature-probe.mjs', import.meta.url), join(work, 'feature-probe.mjs'));
  await writeFile(join(work, 'brief.json'), JSON.stringify(brief));
  await writeFile(join(work, 'requirements.json'), JSON.stringify(requirements));
  await sealScenarios(dir, run, brief, { requirements, acceptance, architecture });
  const verify = async () => {
    assert.deepEqual(await readFile(originalAdapter), await readFile(join(root, 'tests/appfoundry/web-e2e.mjs')));
    assert.deepEqual(await read('scenarios'), original);
    assert.deepEqual(await read('brief'), study.original);
    assert.deepEqual(JSON.parse(await readFile(join(work, 'scenarios.json'), 'utf8')), plan);
  };
  await verify();
  return { run, plan, verify, originalHash: digest(original) };
}

export async function replayCtripSuite(candidate, layer) {
  assert(!layer || ['backend', 'web-e2e'].includes(layer), 'Invalid Ctrip layer');
  const root = await realpath(candidate);
  const study = await ctripAcceptance();
  const output = join(root, 'test-results');
  await mkdir(output, { recursive: true });
  assert.equal(await realpath(output), output);
  const dir = await mkdtemp(join(output, 'study-'));
  try {
    const { run, plan, verify, originalHash } = await prepare(root, dir, study);
    const checks = (await scenarioChecks(dir, run)).filter(s => !layer || s.coverage.layer === layer);
    assert(checks.length);
    const layers = [];
    for (const { args, coverage } of checks.reverse()) {
      const child = spawn(process.execPath, args, { cwd: dir, stdio: ['ignore', 2, 2] });
      const [code, signal] = await once(child, 'exit');
      const { passed, failed, missing, partial, stops } = await readScenarioEvidence(dir, coverage);
      const ok = code === 0 && !signal && !partial && !failed.length && !missing.length && passed.length === coverage.rows.length;
      layers.push({ layer: coverage.layer, expected: coverage.rows.length, ok, code, signal, passed, failed, missing, partial, stops });
    }
    await verify();
    return { diagnosticOnly: true, originalHash, planHash: digest(plan), baseline: study.baseline, digest: study.digest,
      total: plan.scenarios.length, layers };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , root, layer] = process.argv;
  assert(root && process.argv.length <= 4, 'Usage: node benchmarks/arc/ctrip/check-suite.mjs <candidate> [backend|web-e2e]');
  const result = await replayCtripSuite(root, layer);
  console.log(JSON.stringify(result, null, 2));
  if (result.layers.some(item => !item.ok)) process.exitCode = 1;
}
