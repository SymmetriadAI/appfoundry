// Copied into the frozen acceptance workspace. Both the offline audition
// and the shipping app execute this exact sequence of browser operations.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { matchesRoute } from './feature-probe.mjs';

const timeout = 5000;
const normalize = value => value.trim().replace(/\s+/gu, ' ');
const viewports = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const observation = new Set(['location', 'visible', 'value', 'checked', 'text']);

class TrialFailure extends Error {
  constructor(id, phase, step) {
    super(id + ' failed at ' + phase + (phase === 'operation' ? ' step ' + step : ''));
    this.phase = phase;
    if (phase === 'operation') this.step = step;
  }
}

function locate(root, step) {
  return step.role ? root.getByRole(step.role, { name: step.name, exact: true }) :
    root.getByText(step.name, { exact: true });
}

async function visible(locator) {
  await locator.waitFor({ state: 'visible', timeout });
  assert.equal(await locator.count(), 1);
  assert(await locator.evaluate(element => !element.closest('[aria-hidden="true"]') &&
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true })));
}

async function observed(page, step) {
  if (!matchesRoute(step.route, page.url())) return false;
  if (step.action === 'location') return matchesRoute(step.value, page.url());
  let root = page;
  for (const ancestor of step.within) {
    root = locate(root, ancestor);
    if (await root.count() !== 1 || !await root.isVisible()) return false;
  }
  const locator = locate(root, step);
  if (await locator.count() !== 1 || !await locator.isVisible()) return false;
  if (!await locator.evaluate(node => !node.closest('[aria-hidden="true"]') &&
    node.checkVisibility({ opacityProperty: true, visibilityProperty: true }), undefined, { timeout: 500 })) return false;
  switch (step.action) {
    case 'visible': return true;
    case 'value': return await locator.inputValue({ timeout: 500 }) === step.value;
    case 'checked': return await locator.isChecked({ timeout: 500 }) === (step.value === 'true');
    case 'text': return normalize(await locator.innerText({ timeout: 500 })) === normalize(step.value);
    default: return false;
  }
}

async function operate(page, step, beforeAction) {
  if (step.action === 'back' || step.action === 'reload') {
    await page[step.action === 'back' ? 'goBack' : 'reload']({ waitUntil: 'domcontentloaded', timeout });
    return;
  }
  if (observation.has(step.action)) {
    const until = Date.now() + timeout;
    while (!await observed(page, step)) {
      assert(Date.now() < until, 'Missing task outcome');
      await delay(50);
    }
    return;
  }
  let root = page;
  for (const ancestor of step.within) {
    root = locate(root, ancestor);
    await visible(root);
  }
  const locator = locate(root, step);
  if (step.action === 'absent') {
    await locator.waitFor({ state: 'detached', timeout });
    assert.equal(await locator.count(), 0);
    return;
  }
  await visible(locator);
  await beforeAction?.();
  switch (step.action) {
    case 'click': return locator.click({ timeout });
    case 'fill': return locator.fill(step.value, { timeout });
    case 'check': return locator.check({ timeout });
    case 'select': return locator.selectOption({ label: step.value }, { timeout });
    default: throw new Error('Unsupported trial action');
  }
}

function navigatorFor(page) {
  const origin = new URL(page.url()).origin;
  const sameSite = url => url.origin === origin && ['https:', 'http:', 'file:'].includes(url.protocol);
  const at = route => page.waitForURL(url => sameSite(url) && matchesRoute(route, url.href), { waitUntil: 'commit', timeout });
  return {
    at,
    async step(operation, beforeAction) {
      await at(operation.route);
      await operate(page, operation, beforeAction);
      assert(sameSite(new URL(page.url())));
    },
  };
}

// A design capture needs the user's draft and selection on arrival. Stop
// before acting on that page. This partial path can never certify a trial.
export async function reachTrialPage(page, trial, pageId) {
  const index = trial.steps.findIndex(step => step.pageId === pageId);
  assert(index > 0);
  const navigate = navigatorFor(page);
  let step = 0;
  try {
    await navigate.at(trial.route);
    for (const [i, operation] of trial.steps.entries()) {
      step = i + 1;
      if (i >= index && (operation.pageId !== pageId || !observation.has(operation.action))) break;
      await navigate.step(operation);
    }
    await navigate.at(trial.steps[index].route);
    await visible(page.locator('[data-af-page="' + pageId + '"]'));
  } catch {
    throw new TrialFailure(trial.id, 'operation', step);
  }
}

function checkRecords(record, snapshot, final) {
  assert(Array.isArray(snapshot));
  const expected = record.items.flatMap(item =>
    !final || item.key !== record.target ? [item] :
      record.nextState === null ? [] : [{ ...item, state: record.nextState }]);
  const ordered = rows => rows.map(({ key, label, state }) => ({ key, label, state }))
    .sort((a, b) => a.key.localeCompare(b.key));
  // Avoid printing actual values, names or keys if a shipping read is wrong.
  assert.deepEqual(ordered(snapshot), ordered(expected), 'Unexpected record set');
}

export async function replayTrial(session, trial, capture) {
  const { page } = session;
  const { id, steps, record } = trial;
  const navigate = navigatorFor(page);
  let step = 0;
  let phase = 'initial', acted = false;
  try {
    await navigate.at(trial.route);
    if (record) checkRecords(record, await session.readRecords(), false);
    await capture?.(page, 0);
    assert(!await observed(page, steps.at(-1)), 'The outcome was already present before acting.');
    phase = 'operation';
    for (const operation of steps) {
      step++;
      await navigate.step(operation, acted ? undefined : async () => {
        // Wait for hydration and the real action target before ruling out
        // a result that arrived after the first paint without user input.
        phase = 'initial';
        assert(!await observed(page, steps.at(-1)));
        acted = true;
        phase = 'operation';
      });
      if (step === steps.length || step === Math.ceil(steps.length / 2)) await capture?.(page, step);
    }
    assert(acted);
    if (record) {
      phase = 'records';
      checkRecords(record, await session.readRecords(), true);
      if (session.writes) assert.deepEqual(session.writes, [record.target], 'Unexpected record writes');
    }
    return { id, steps: steps.length, records: Boolean(record) };
  } catch {
    throw new TrialFailure(id, phase, step);
  }
}

// Swap the selected key with the first stored key. This preserves every
// label, value, step and expected result while challenging positional writes.
export function reorderedTrial(trial) {
  const { record } = trial;
  const items = record.items.slice();
  const index = items.findIndex(row => row.key === record.target);
  assert(index > 0, 'Expected a non-first record.');
  [items[0], items[index]] = [items[index], items[0]];
  return { ...trial, record: { ...record, items } };
}

// Only setup, viewport and initial, non-secret records go to the adapter.
// It never receives the expected key, postconditions or browser instructions.
export async function runTrials(adapter, trials) {
  const observations = [];
  const contexts = new WeakSet();
  async function observe(trial, viewport) {
    const { id, actor, route, locale, setup, record } = trial;
    let session, observation;
    try {
      session = await adapter.openTrial({ id, actor, locale, route, setup, viewport: { ...viewport },
        ...(record && { feature: record.feature, records: structuredClone(record.items) }) });
      assert(session?.page && typeof session.close === 'function');
      assert.deepEqual(session.page.viewportSize(), viewport);
      const context = session.page.context();
      assert(!contexts.has(context));
      contexts.add(context);
      const result = await replayTrial(session, trial);
      observation = { ...result, passed: true };
    } catch (error) {
      observation = error instanceof TrialFailure
        ? { id, passed: false, phase: error.phase, ...(error.step && { step: error.step }) }
        : { id, passed: false, phase: 'session' };
    }
    try {
      await session?.close?.();
    } catch {
      if (observation.passed) observation = { id, passed: false, phase: 'cleanup' };
    }
    return observation;
  }
  for (const trial of trials) for (const viewport of viewports) {
    let result = await observe(trial, viewport);
    if (result.passed && trial.record) {
      result = { ...await observe(reorderedTrial(trial), viewport), reordered: true };
    }
    observations.push({ ...result, width: viewport.width });
  }
  return observations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , token, ...selected] = process.argv;
  assert(/^[a-f0-9]{32}$/.test(token), 'Invalid trial token');
  const bytes = await readFile('.appfoundry/web-trials.json');
  const plan = JSON.parse(bytes);
  const trials = plan.trials.filter(trial => !selected.length || selected.includes(trial.id));
  assert(trials.length && (!selected.length || trials.length === selected.length), 'Missing task trials');
  const adapter = await import('../tests/appfoundry/web-e2e.mjs');
  try {
    const observations = await runTrials(adapter, trials);
    const report = { token, digest: createHash('sha256').update(bytes).digest('hex'), observations };
    await mkdir('test-results/appfoundry', { recursive: true });
    await writeFile('test-results/appfoundry/trials-' + token + '.json', JSON.stringify(report), { flag: 'wx' });
    if (observations.some(item => !item.passed)) process.exitCode = 1;
  } finally {
    try { await adapter.shutdown?.(); } catch {
      process.exitCode = 1;
      console.error('Web task cleanup failed.');
    }
  }
}
