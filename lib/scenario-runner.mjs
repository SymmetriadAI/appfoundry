// Copied into .appfoundry at freeze. No project code runs in the worker process.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value, (_key, obj) =>
    obj && typeof obj === 'object' && !Array.isArray(obj) ?
      Object.fromEntries(Object.keys(obj).sort().map(key => [key, obj[key]])) : obj)).digest('hex');
}

export function stepsFor(plan, scenario) {
  const { input, expect, featureId } = scenario;
  const prefix = input.from ? plan.prefixes[featureId][input.from] : [];
  return [...prefix, { input, expect }];
}

export function selectScenarios(plan, layer, flow) {
  return plan.scenarios.filter(s => s.layer === layer && (!flow || s.flowIds.includes(flow)));
}

export function selectWebRehearsal(plan, ids) {
  const requested = new Set(ids);
  const rows = plan.scenarios.filter(s => s.layer === 'web-e2e' && requested.has(s.id));
  assert(rows.length && requested.size === ids.length && rows.length === ids.length,
    'Missing, duplicate or non-Web rehearsal scenario.');
  return rows;
}

export function scenarioPaths(token) {
  const base = 'test-results/appfoundry/scenarios-' + token;
  return { path: base + '.json', progressPath: base + '.jsonl' };
}

async function visibleResult(layer, locator, deviceProof, view) {
  if (layer === 'web-e2e') {
    assert(locator && !deviceProof, 'Return a live locator for this step');
    const page = locator.page();
    assert(!page.isClosed() && /^(https?|file):/.test(new URL(page.url()).protocol), 'Open the running or built app');
    await locator.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await locator.count(), 1, 'Expected a single result');
    assert(await locator.evaluate(node => node.isConnected && !!node.getClientRects().length &&
      (!node.checkVisibility || node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))), 'Invisible result');
    if (view) {
      const matches = await locator.evaluate((node, expected) => {
        const marker = node.closest('[data-af-feature]');
        if (marker?.dataset.afFeature !== expected.feature) return false;
        if (expected.state && (marker.dataset.afState !== expected.state ||
            marker.closest('[data-af-page]')?.dataset.afPage !== expected.page)) return false;
        return !expected.feedback || (node.dataset.afFeedback === expected.feedback &&
          !node.closest('[aria-hidden="true"]') && Boolean(node.innerText?.trim()));
      }, view);
      assert(matches, 'Visible result does not match the approved state or feedback for ' + view.feature);
    }
  } else if (layer === 'native-e2e') {
    assert(!locator && ['ios', 'android'].includes(deviceProof?.platform) && deviceProof.visible === true,
      'Missing native device observation');
  } else assert(!locator && !deviceProof, 'Unexpected platform evidence in backend check');
}

export const driverFor = (plan, { layer, input }) =>
  plan.version === 2 && input.profile === 'follow-approval' && layer !== 'native-e2e' ? 'follow-approval' : layer;

// Business histories may use the same event name with a string journey ID.
export const webJourneyOf = ({ layer, input }) =>
  layer === 'web-e2e' && input.event === 'web-journey' && Array.isArray(input.journey?.steps) ? input.journey : undefined;

export const webHandoffOf = ({ layer, input }) =>
  layer === 'web-e2e' && input.event === 'web-handoff' && Array.isArray(input.handoff?.legs) ? input.handoff : undefined;

export function journeyReasons(step) {
  return ['ambiguous', 'not-found', 'hidden', 'disabled', 'wrong-route',
    ...(['records', 'openRecord', 'removeRecord'].includes(step.action)
      ? ['record-set', 'record-order', 'unexpected-visible', 'unreadable', 'mismatch'] : []),
    ...(step.action === 'records' && step.differBy ? ['record-difference'] : []),
    ...(step.action === 'records' && step.empty ? ['empty-message'] : []),
    ...(step.action === 'reload' ? ['reload-failed'] : []),
    ...(step.target.transfer ? ['transfer-mismatch'] : []),
    ...(step.target.absent ? ['unexpected-visible'] : []),
    ...(step.read ? ['unreadable'] : []),
    ...(step.action === 'assert' ? ['mismatch'] : [])];
}

export function journeyStop(journey, error) {
  const step = error?.journeyStep;
  if (!journey || !Number.isSafeInteger(step) || !journey.steps[step - 1]) return {};
  const reason = error.observation;
  return { step, ...(journeyReasons(journey.steps[step - 1]).includes(reason) && { reason }) };
}

export async function exercise(adapter, plan, scenario, probe) {
  const { expect, rules, view, ...context } = scenario;
  if (webHandoffOf(scenario)) {
    const { runWebHandoff } = await import('./web-journey-runner.mjs');
    const paths = new Map(plan.scenarios.map(webJourneyOf).filter(Boolean).map(path => [path.id, path]));
    await runWebHandoff(adapter, paths, scenario.input);
    return digest([scenario.id, { input: scenario.input, expect }]);
  }
  const journey = webJourneyOf(scenario);
  if (journey) {
    const { runWebJourney } = await import('./web-journey-runner.mjs');
    await runWebJourney(adapter, journey);
    return digest([scenario.id, { input: scenario.input, expect }]);
  }
  const selectors = scenario.layer === 'backend' && scenario.input.module && plan.httpAdapters?.[scenario.input.module];
  let session;
  if (selectors) {
    const { openHttp } = await import('../appfoundry-kit/v1/http.adapter.mjs');
    const observers = Object.fromEntries(Object.keys(expect.facts).map(key => [key, selectors[key]]));
    session = await openHttp(adapter, structuredClone(context), observers);
  } else if (driverFor(plan, scenario) === 'follow-approval') {
    const { openApproval } = await import('./follow-approval.mjs');
    session = await openApproval(await adapter.openDriver(structuredClone(context)), context);
  } else session = await adapter.open(structuredClone(context));
  const trace = [scenario.id];
  try {
    assert(typeof session?.step === 'function' && typeof session.close === 'function', 'Missing step or close');
    for (const action of scenario.input.given ?? []) {
      probe?.enter(action);
      assert.equal(await session.given(action), true, 'Missing setup action ' + action);
      probe?.leave();
      trace.push(action);
    }
    for (const step of stepsFor(plan, scenario)) {
      const final = step.input === scenario.input;
      if (final) probe?.enter();
      const observation = await session.step(structuredClone(step.input));
      probe?.leave();
      assert(observation && typeof observation === 'object', 'Missing observation');
      const { locator, deviceProof, ...actual } = observation;
      await visibleResult(scenario.layer, locator, deviceProof, final ? view : undefined);
      if (final && probe) return probe.observe(actual, step.expect);
      // Do not serialize real customer data (including failing observations).
      const keys = new Set([...Object.keys(actual), ...Object.keys(step.expect)]);
      for (const key of keys) {
        assert.deepEqual(actual[key], step.expect[key], 'Unexpected ' + key + ' at ' + step.input.event);
      }
      assert.deepEqual(actual, step.expect, 'Unexpected observation shape');
      trace.push({ input: step.input, expect: actual });
    }
    return digest(trace);
  } finally { await session?.close?.(); }
}

// Only fixed, versioned mutations of the bundled kit. Never edit the checkout.
async function mutate(id, mutations) {
  assert(typeof id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(id) && mutations && Object.hasOwn(mutations, id),
    'Unknown kit');
  const [original, replacement] = mutations[id];
  const kit = new URL('../appfoundry-kit/v1/', import.meta.url);
  const source = await readFile(new URL(id + '.mjs', kit), 'utf8');
  const check = await readFile(new URL(id + '.check.mjs', kit));
  assert.equal(source.split(original).length, 2, 'Kit mutation target changed');
  const dir = await mkdtemp(join(tmpdir(), 'af-mutant-'));
  try {
    await writeFile(join(dir, id + '.check.mjs'), check);
    const execute = async code => {
      await writeFile(join(dir, id + '.mjs'), code);
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      return spawnSync(process.execPath, ['--test','--test-reporter=tap',id + '.check.mjs'],
        { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    };
    const baseline = await execute(source);
    assert(baseline.status === 0 && /# pass [1-9]/.test(baseline.stdout), 'Kit baseline failed');
    const mutant = await execute(source.replace(original, replacement));
    assert(mutant.status === 1 && /ERR_ASSERTION/.test(mutant.stdout),
      'Kit mutation survived or failed outside an assertion: ' + id);
    console.log('Detected ' + id + ' regression: ' + original + ' → ' + replacement);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function main() {
  const [layer, token, flow = '', ...ids] = process.argv.slice(2);
  const plan = JSON.parse(await readFile(new URL('scenarios.json', import.meta.url),'utf8'));
  if (layer === 'mutate') return mutate(token, plan.kitMutations);
  assert(['web-e2e','native-e2e','backend'].includes(layer) && /^[a-f0-9]{64}$/.test(token), 'Invalid scenario invocation');
  const scoped = flow === '--rehearse';
  assert(scoped ? layer === 'web-e2e' : !ids.length, 'Invalid scenario selection');
  const selected = scoped ? selectWebRehearsal(plan, ids) : selectScenarios(plan, layer, flow);
  assert(selected.length, 'No scenarios selected');
  const adapters = new Map();
  const results = [];
  const root = new URL('../', import.meta.url);
  const { path, progressPath } = scenarioPaths(token);
  const report = new URL(path, root);
  await mkdir(new URL('.', report), { recursive: true });
  const header = { version: 1, token, layer, planHash: digest(plan) };
  // A timeout or an uncaught browser error can kill this process between
  // cases. Persist only the compact evidence, never the observed values.
  const progress = await open(new URL(progressPath, root), 'wx', 0o600);
  try {
    await progress.writeFile(JSON.stringify(header) + '\n');
    for (const scenario of selected) {
      try {
        const driver = driverFor(plan, scenario);
        if (!adapters.has(driver)) adapters.set(driver, await import(new URL('../tests/appfoundry/' + driver + '.mjs', import.meta.url)));
        const trace = await exercise(adapters.get(driver), plan, scenario);
        results.push({ id: scenario.id, status: 'passed', trace });
      } catch (error) {
        const journey = webJourneyOf(scenario);
        const handoff = webHandoffOf(scenario);
        const stop = handoff ? { leg: error.leg, reason: error.reason } : journeyStop(journey, error);
        results.push({ id: scenario.id, status: 'failed', ...stop });
        process.exitCode = 1;
        // Avoid printing assertion diffs, which can contain user data.
        if (handoff) console.error(scenario.id, scenario.caseId, handoff.id, scenario.input.width, stop.leg, stop.reason);
        else if (journey) console.error(scenario.id, scenario.caseId, journey.id, stop.step ?? 'session', stop.reason ?? 'failed');
        else console.error(scenario.id, scenario.caseId, String(error?.message ?? error).split('\n')[0].slice(0, 220));
      }
      await progress.writeFile(JSON.stringify(results.at(-1)) + '\n');
    }
  } finally {
    await Promise.all([progress.close(), ...[...adapters.values()].map(adapter => adapter.shutdown?.())]);
  }
  await writeFile(report, JSON.stringify({ ...header, results }), { flag: 'wx', mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
