import { randomUUID } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateWebMutation, webMutationStatus } from './web-mutation.mjs';
import { validateMutation } from './application-mutation.mjs';
import { adapterFile, usesScenarios } from './scenario-plan.mjs';
import { assert, paths, readJSON, within } from './stage-files.mjs';
import { digest, driverFor, journeyReasons, scenarioPaths, selectScenarios, selectWebRehearsal, stepsFor, webHandoffOf, webJourneyOf } from './scenario-runner.mjs';

export async function applicationChecks(cwd, run, manifest) {
  if (manifest.webMutations !== undefined) {
    assert(run.protocolVersion >= 28 && run.platforms.includes('web') && usesScenarios(run) &&
      Array.isArray(manifest.webMutations) && manifest.webMutations.length <= 8, 'Web mutations require up to eight v28 Web bindings');
  }
  if (!usesScenarios(run) || !(run.protocolVersion >= 17)) return [];
  const plan = await readJSON(cwd, paths.scenarioPlan);
  const targets = plan.mutationTargets ?? [];
  const bindings = manifest.applicationMutations ?? [];
  assert(Array.isArray(bindings) && bindings.length === targets.length,
    '请按 scenarios.json 中 mutationTargets 的顺序配置 checks.json 的 applicationMutations');
  const checks = [];
  for (const [index, target] of targets.entries()) {
    const binding = bindings[index];
    const scenario = validateMutation(plan, index, binding);
    const id = 'application-mutation-' + target.market;
    const kind = 'application-mutation';
    assert(!manifest.checks.some(c => c.id === id), 'Reserved mutation check ID ' + id);
    const { rule, scenarioId } = target;
    if (binding.unsupported) {
      checks.push({ id, kind, rule, scenarioId, reason: binding.unsupported });
      continue;
    }
    const source = await readFile(await within(cwd, binding.file), 'utf8');
    assert(source.split(binding.expression).length === 2, id + ' 需要能唯一定位的业务表达式');
    const token = digest([randomUUID(), run.id, run.checkpoint, scenarioId]);
    const expected = { version: 1, token, scenarioId, fact: binding.fact,
      planHash: digest(plan), bindingHash: digest(binding), sourceHash: digest(source) };
    checks.push({ id, kind, cwd: '.', requiresBrowser: scenario.layer === 'web-e2e',
      args: [paths.mutationRunner, String(index), token], baseline: 'scenarios-' + scenario.layer,
      mutation: { rule, scenarioId, file: binding.file, operator: binding.operator, fact: binding.fact },
      expected, path: 'test-results/appfoundry/mutation-' + token + '.json' });
  }
  const challenged = new Set();
  for (const [index, binding] of (manifest.webMutations ?? []).entries()) {
    const scenario = validateWebMutation(plan, binding);
    const journey = webJourneyOf(scenario);
    const { scenarioId, step, script: file, operator, absent } = binding;
    const { expect } = journey.steps[step - 1];
    const fact = absent ?? expect.fact ?? expect.sameAs;
    const id = 'web-mutation-' + (index + 1);
    const key = digest(binding);
    assert(!manifest.checks.some(c => c.id === id) && !challenged.has(key), 'Reserved or duplicate Web mutation ' + id);
    challenged.add(key);
    const token = digest([randomUUID(), run.id, run.checkpoint, scenarioId, key]);
    const expected = { version: 1, token, planHash: digest(plan), bindingHash: key, scenarioId, step };
    checks.push({ id, kind: 'application-mutation', cwd: '.', requiresBrowser: true,
      args: [paths.webMutationRunner, String(index), token], baseline: 'scenarios-web-e2e',
      mutation: { rule: 'journey.' + journey.id, journeyId: journey.id, step, scenarioId, file, operator, fact },
      webTarget: { step, absent }, expected, path: 'test-results/appfoundry/mutation-' + token + '.json' });
  }
  return checks;
}

export function compareMutation(spec, report) {
  if (spec.webTarget) {
    const { status, trials, ...observed } = report;
    assert(isDeepStrictEqual(observed, spec.expected) && status === webMutationStatus(spec.webTarget, trials),
      'Browser mutation evidence does not match the issued challenge');
    return { ...spec.mutation, status, trials };
  }
  const { status, ...observed } = report;
  assert(['killed','survived','unreached','invalid'].includes(status) && isDeepStrictEqual(observed, spec.expected),
    '应用变异报告与运行批次、规则、源文件或目标事实不一致');
  return { ...spec.mutation, status };
}

export function scenarioChecks(cwd, run) {
  return planChecks(cwd, run);
}

export async function rehearsalChecks(cwd, run, ids) {
  assert(run.protocolVersion >= 33 && usesScenarios(run) && ids.length, 'Missing Web rehearsal plan.');
  return planChecks(cwd, run, ids);
}

async function planChecks(cwd, run, rehearsal) {
  if (!usesScenarios(run)) return [];
  const plan = await readJSON(cwd, paths.scenarioPlan);
  assert(plan.version === (run.protocolVersion >= 16 ? 2 : 1) && plan.runId === run.id && plan.scenarios?.length, '当前运行缺少冻结场景');
  const planHash = digest(plan);
  const checks = [];
  for (const layer of rehearsal ? ['web-e2e'] : ['web-e2e','native-e2e','backend']) {
    const selected = rehearsal ? selectWebRehearsal(plan, rehearsal) : selectScenarios(plan, layer);
    if (!selected.length) continue;
    for (const driver of new Set(selected.map(s => driverFor(plan, s)))) await within(cwd, adapterFile(driver));
    const token = digest([randomUUID(), run.id, run.planDigest, run.checkpoint, layer, planHash]);
    const rows = selected.map(s => ({
      id: s.id, caseId: s.caseId, featureId: s.featureId,
      ...(webHandoffOf(s) && { handoff: { id: s.input.handoff.id, length: s.input.handoff.legs.length, width: s.input.width } }),
      ...(webJourneyOf(s) && { journey: { id: s.input.journey.id, length: s.input.journey.steps.length,
        ...(run.protocolVersion >= 28 && { reasons: s.input.journey.steps.map(journeyReasons) }) } }),
      ...(s.rules && { rules: s.rules }),
      trace: digest([s.id, ...(s.input.given ?? []), ...stepsFor(plan, s)]),
    }));
    checks.push({
      kind: 'scenario', id: 'scenarios-' + layer, cwd: '.', requiresBrowser: layer === 'web-e2e',
      args: [paths.scenarioRunner, layer, token, ...(rehearsal ? ['--rehearse', ...rehearsal] : [])],
      coverage: { layer, planHash, token, rows, ...scenarioPaths(token) },
    });
  }
  const count = rehearsal ? rehearsal.length : plan.scenarios.length;
  assert(count > 0 && checks.reduce((sum, c) => sum + c.coverage.rows.length, 0) === count, '场景分层不完整');
  return checks;
}

// Treat output from the project process as untrusted. Match every individual
// trace against the pre-execution plan, including each intermediate operation.
export function compareScenarios({ layer, token, planHash, rows }, report) {
  assert(report?.version === 1 && report.layer === layer && report.token === token && report.planHash === planHash &&
    Array.isArray(report.results), '场景报告的版本、执行批次、测试层或规格摘要有误');
  const expected = new Map(rows.map(row => [row.id,row]));
  assert(expected.size && expected.size === rows.length, '场景清单为空或存在重复 ID');
  const seen = new Set(), passed = [], failed = [], stops = [];
  for (const result of report.results) {
    const row = expected.get(result?.id);
    assert(row && !seen.has(row.id), '场景结果未知或重复');
    seen.add(row.id);
    if (result.status === 'passed' && result.trace === row.trace &&
        Object.keys(result).every(key => ['id', 'status', 'trace'].includes(key))) passed.push(row.id);
    else {
      failed.push(row.id);
      // Retain only a bounded step and codes that can occur on that exact step.
      if (row.handoff && result.status === 'failed' && Number.isSafeInteger(result.leg) &&
          result.leg > 0 && result.leg <= row.handoff.length) {
        const reason = ['session', 'journey', 'identity', 'cleanup'].includes(result.reason) && result.reason;
        stops.push({ id: row.id, leg: result.leg, ...(reason && { reason }) });
      }
      if (row.journey && result.status === 'failed' && Number.isSafeInteger(result.step) &&
          result.step >= 1 && result.step <= row.journey.length) {
        const allowed = row.journey.reasons?.[result.step - 1];
        stops.push({ id: row.id, step: result.step, ...(allowed?.includes(result.reason) && { reason: result.reason }) });
      }
    }
  }
  const missing = rows.filter(r => !seen.has(r.id)).map(r => r.id);
  return { passed, failed, missing, ...(stops.length && { stops }) };
}

export async function readScenarioEvidence(cwd, coverage) {
  const { path, progressPath, rows, token, layer, planHash } = coverage;
  // A malformed final report must fail validation, even with a valid journal.
  const final = await lstat(join(cwd, path)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (final) return compareScenarios(coverage, await readJSON(cwd, path));

  const bytes = await readFile(await within(cwd, progressPath), 'utf8');
  // Only newline-terminated records were written in full before interruption.
  const end = bytes.lastIndexOf('\n');
  assert(end > 0, '场景进度缺少批次信息');
  const lines = bytes.slice(0, end).split('\n', rows.length + 2);
  assert(lines.length <= rows.length + 1, '场景进度超出计划');
  let records;
  try { records = lines.map(line => JSON.parse(line)); }
  catch { throw new Error('场景进度记录格式无效'); }
  const [header, ...results] = records;
  assert(isDeepStrictEqual(header, { version: 1, token, layer, planHash }), '场景进度的批次或规格有误');
  assert(results.every((result, i) => result?.id === rows[i].id), '场景进度与执行顺序不符');
  return { ...compareScenarios(coverage, { ...header, results }), partial: true };
}

export function summarizeScenarios(checks, evidence) {
  const byId = new Map(evidence.filter(e => e.kind === 'scenario').map(e => [e.id,e]));
  return checks.map(({ id, coverage: { layer, planHash, rows } }) => {
    const item = byId.get(id);
    const passed = new Set(item?.scenarios?.passed);
    const failed = new Set(item?.scenarios?.failed);
    const stops = new Map(item?.scenarios?.stops?.map(({ id, ...stop }) => [id, stop]));
    const journeys = [], handoffs = [];
    const features = new Map(), cases = new Map(), rules = new Map();
    const count = (map, key, ok) => {
      if (!key) return;
      const summary = map.get(key) ?? { id: key, expected: 0, passed: 0 };
      summary.expected++;
      if (ok) summary.passed++;
      map.set(key, summary);
    };
    for (const row of rows) {
      const ok = passed.has(row.id);
      if (row.handoff) handoffs.push({ id: row.handoff.id, width: row.handoff.width,
        status: ok ? 'passed' : failed.has(row.id) ? 'failed' : 'unrun', ...stops.get(row.id) });
      if (row.journey) journeys.push({ id: row.journey.id,
        status: ok ? 'passed' : failed.has(row.id) ? 'failed' : 'unrun',
        ...stops.get(row.id) });
      count(features, row.featureId, ok);
      count(cases, row.caseId, ok);
      for (const rule of row.rules ?? []) count(rules, row.featureId + '/' + rule, ok);
    }
    return { layer, planHash, expected: rows.length, passed: passed.size,
      complete: !!item?.passed && !item.scenarios?.partial && passed.size === rows.length,
      ...(journeys.length && { journeys }),
      ...(handoffs.length && { handoffs }),
      features: [...features.values()], cases: [...cases.values()], ...(rules.size && { rules: [...rules.values()] }) };
  });
}
