#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { assertBrowserHost } from '../lib/browser-host.mjs';
import { DEFAULT_MODEL } from '../lib/catalog.mjs';
import { createCheckRunner } from '../lib/check-runner.mjs';
import { codexServiceTier, safeDiagnostic } from '../lib/codex.mjs';
import { createController } from '../lib/engine.mjs';
import { BENCHMARK_CASES } from '../lib/landing-eval.mjs';
import { conceptMode } from '../lib/landing-concepts.mjs';
import { imageConcurrency } from '../lib/prototype-work.mjs';
import { loadProjectEnvironment } from '../lib/runtime.mjs';
import { verificationEnvironment } from '../lib/stage-checks.mjs';
import { assert, within } from '../lib/stage-files.mjs';
import { executeStage } from '../lib/stages.mjs';
import { createStore } from '../lib/store.mjs';
import {
  benchmarkGroups, benchmarkRequest, noLibraryGroup, probeDigest, runWebTask,
} from '../lib/web-benchmark.mjs';
import { decodeScores, publishReport, saveJson } from '../lib/web-eval-report.mjs';
import { createWorker } from '../lib/worker.mjs';

const { values } = parseArgs({ options: {
  case: { type: 'string' }, 'compare-library': { type: 'boolean' }, repeat: { type: 'string', default: '1' },
  'timeout-minutes': { type: 'string', default: '180' }, report: { type: 'string' }, score: { type: 'string' },
  preflight: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, out: { type: 'string', default: 'test-results/web-eval' },
} });
const load = async path => JSON.parse(await readFile(path, 'utf8'));

function plan() {
  const dry = values['dry-run'] || values.preflight;
  const selected = values['compare-library'] ? benchmarkGroups : ['relaxed'];
  const ids = values.case === 'pilot' ? ['appfoundry-devtool', 'ops-approval-workbench'] :
    values.case === 'all' || !values.case && dry ? Object.keys(BENCHMARK_CASES) : [values.case];
  assert(ids.every(id => Object.hasOwn(BENCHMARK_CASES, id)), 'Choose --case <id>|pilot|all or use --dry-run.');
  const repeat = Number(values.repeat), timeoutMs = Number(values['timeout-minutes']) * 60000;
  assert(Number.isSafeInteger(repeat) && repeat >= 1 && repeat <= 100, 'Choose 1–100 repetitions.');
  assert(Number.isSafeInteger(timeoutMs) && timeoutMs >= 60000 && timeoutMs <= 2147483647, 'Invalid timeout.');
  const trials = [];
  for (let round = 1; round <= repeat; round++) {
    for (const [index, caseId] of ids.entries()) {
      // Rotate execution order across cases and repetitions.
      const shift = (round + index - 1) % selected.length;
      for (const workflow of [...selected.slice(shift), ...selected.slice(0, shift)]) {
        const request = benchmarkRequest(BENCHMARK_CASES[caseId], workflow);
        trials.push({ caseId, round, workflow, flows: request.spec.brief.flows.map(flow => flow.id),
          folder: [caseId, round, workflow].join('-') });
      }
    }
  }
  return { selected, trials, timeoutMs };
}

async function evaluate(root, trial, timeoutMs) {
  const { caseId, workflow, folder } = trial;
  const item = BENCHMARK_CASES[caseId];
  const home = join(root, folder);
  await mkdir(home);
  const report = join(home, 'result.json');
  console.log(report);
  const summary = {
    ...trial, status: 'pending', model: { ...DEFAULT_MODEL }, probeDigest,
    settings: { timeoutMs, maxRepairs: 3, node: process.version, os: process.platform, arch: process.arch,
      network: process.env.APPFOUNDRY_CODEX_NETWORK === '1', concepts: process.env.APPFOUNDRY_VISUAL_CONCEPT ?? 'default',
      imageConcurrency: imageConcurrency(), serviceTier: codexServiceTier() },
    conceptMode: conceptMode(),
    runner: process.env.APPFOUNDRY_CHECK_RUNNER || 'docker', modelCalls: [], attempts: [], usage: [],
    previewMs: null, firstBrowserPassMs: null, firstTaskPassMs: null, acceptanceMs: null, deliveryMs: null,
    regressions: 0, interventions: 0, infrastructure: false,
  };
  const signal = AbortSignal.timeout(timeoutMs);
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  try {
    const store = createStore({ home, url: '', key: '' });
    const controller = createController(store);
    const { id: runId, specification } = await controller.startFromSpec(benchmarkRequest(item, workflow));
    Object.assign(summary, { runId, specDigest: specification.digest });
    const worker = createWorker(store, { home, async executeStage(context) {
      const { stage, onEvent, cwd } = context;
      if (!summary.baseTree) {
        const tree = await promisify(execFile)('git', ['rev-parse', 'HEAD^{tree}'], { cwd, signal });
        summary.baseTree = tree.stdout.trim();
      }
      const attempt = { stage, startMs: elapsed() };
      summary.attempts.push(attempt);
      try {
        const result = await executeStage({
          ...context,
          benchmarkWithoutLibrary: workflow === noLibraryGroup,
          onModelTiming: timing => summary.modelCalls.push({ stage, ...timing }),
          onModelUsage: usage => summary.usage.push({ stage, ...usage }),
          onEvent: event => {
            if (event.type === 'browser-passed') summary.firstBrowserPassMs ??= elapsed();
            if (event.type === 'design-references') attempt.designReferences = event.message;
            return onEvent(event);
          },
          benchmark: async options => {
            const captureDir = folder + '/capture-' + summary.attempts.length;
            attempt.taskPassed = false;
            try {
              const task = await runWebTask({ ...options, item, output: join(root, captureDir) });
              if (task.code === 0) {
                attempt.taskPassed = true;
                attempt.captureDir = captureDir;
                summary.firstTaskPassMs ??= elapsed();
              }
              return task;
            } finally {
              if (!attempt.taskPassed && summary.firstTaskPassMs !== null) summary.regressions++;
            }
          },
        });
        if (stage === 'prototype' && result.artifacts?.some(entry => entry.kind === 'image')) summary.previewMs ??= elapsed();
        if (stage === 'verify') {
          const { commandsPassed, infrastructure, review, runnerDetails, evidence } = result.result;
          Object.assign(attempt, { passed: result.passed, commandsPassed, infrastructure, blockers: review?.findings ?? [],
            reused: review?.reused, resolvedIds: review?.resolvedIds,
            failures: evidence.filter(row => !row.passed).map(({ id, output }) => ({ id, output: safeDiagnostic(output) })) });
          summary.firstVerificationPassed ??= result.passed;
          summary.firstTaskPassed ??= Boolean(attempt.taskPassed);
          summary.runnerDetails = runnerDetails ?? null;
          summary.infrastructure ||= infrastructure;
          if (review?.inputDigest) summary.unresolved = review.findings.length;
          if (result.passed) {
            assert(attempt.taskPassed, 'External task was not run.');
            summary.acceptanceMs = elapsed();
            summary.captureDir = attempt.captureDir;
          }
        }
        return result;
      } finally { attempt.endMs = elapsed(); }
    } });
    let run;
    do {
      signal.throwIfAborted();
      if (!await worker.tick(signal)) throw new Error('Worker stopped before reaching a terminal state.');
      run = await controller.get({ runId });
      if (run.status === 'completed') summary.deliveryMs = elapsed();
      Object.assign(summary, {
        status: run.status, stage: run.currentStage, elapsedMs: elapsed(), error: run.error, repairs: run.repairCount,
        workspace: run.workspace, checkpoint: run.checkpoint, deliveryCommit: run.deliveryCommit,
        protocolVersion: run.protocolVersion, graph: run.stageGraph,
        screenshots: run.artifacts.filter(file => file.kind === 'image').map(({ stage, path }) => ({ stage, path })),
      });
      await saveJson(report, summary);
      console.log(run.status, run.currentStage, summary.elapsedMs + 'ms');
      signal.throwIfAborted();
    } while (run.status === 'queued');
  } catch (error) {
    summary.status = signal.aborted ? 'timeout' : 'failed';
    summary.error = safeDiagnostic(error.message);
    console.error(summary.status, summary.error);
  }
  summary.elapsedMs = elapsed();
  summary.landingConceptsEnabled = summary.modelCalls.some(call => call.pass === 'concept-image');
  summary.calls = summary.modelCalls.length;
  const turns = summary.usage.filter(row => !row.images);
  summary.usageComplete = turns.length === summary.calls && turns.length > 0;
  for (const [field, name] of [['input_tokens', 'inputTokens'], ['cached_input_tokens', 'cachedInputTokens'], ['output_tokens', 'outputTokens']]) {
    summary[name] = summary.usageComplete && turns.every(row => Number.isFinite(row[field]))
      ? turns.reduce((sum, row) => sum + row[field], 0) : null;
  }
  summary.imageEvents = summary.usage.filter(row => row.images).length;
  await saveJson(report, summary);
  return summary;
}

async function main() {
  if (values.score) {
    assert(values.report, 'Provide --report <report-directory> --score <scores.json>.');
    const key = await load(join(values.report, 'key.json'));
    console.log(JSON.stringify(decodeScores(key, await load(values.score)), null, 2));
    return;
  }
  if (values.report) {
    const root = resolve(values.report);
    const { trials, selected } = await load(join(root, 'batch.json'));
    const rows = [];
    for (const trial of trials) {
      try {
        assert(trial.folder === [trial.caseId, trial.round, trial.workflow].join('-') &&
          Object.hasOwn(BENCHMARK_CASES, trial.caseId) && selected.includes(trial.workflow) && benchmarkGroups.includes(trial.workflow) &&
          Number.isSafeInteger(trial.round), 'Invalid batch entry.');
        const filename = trial.folder + '/result.json';
        await lstat(join(root, filename));
        const data = await load(await within(root, filename, { maxBytes: 32 * 1024 * 1024 }));
        assert(data.folder === trial.folder && data.workflow === trial.workflow && data.round === trial.round &&
          data.caseId === trial.caseId, 'Result does not match the scheduled trial.');
        rows.push(data);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        rows.push({ ...trial, status: 'missing' });
      }
    }
    console.log(await publishReport(root, rows, selected));
    return;
  }
  const batch = plan();
  if (values['dry-run']) {
    console.log(JSON.stringify(batch.trials, null, 2));
    return;
  }
  loadProjectEnvironment();
  const output = resolve(values.out);
  await mkdir(output, { recursive: true });
  // Fail before any generation if the requested verifier cannot be provisioned.
  const runner = await createCheckRunner({ cwd: output, run: { platforms: ['web'] }, env: verificationEnvironment() });
  try {
    await assertBrowserHost();
  } finally { await runner.close(); }
  if (values.preflight) {
    console.log(JSON.stringify({ runner: runner.kind, details: runner.details, workflows: batch.selected, trials: batch.trials.length }));
    return;
  }
  const root = await mkdtemp(join(output, 'batch-'));
  await saveJson(join(root, 'batch.json'), batch);
  const results = [];
  for (const trial of batch.trials) {
    const result = await evaluate(root, trial, batch.timeoutMs);
    results.push(result);
    if (result.status !== 'completed') process.exitCode = 1;
  }
  console.log(await publishReport(root, results, batch.selected));
}

try {
  await main();
} catch (error) {
  console.error(safeDiagnostic(error.message));
  process.exitCode = 1;
}
