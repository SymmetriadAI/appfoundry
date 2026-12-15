// Frozen browser challenge. The two sessions use the same application bytes
// and the same journey. Only the isolated second session alters a value.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { digest, webJourneyOf } from './scenario-runner.mjs';
import { replayJourney } from './web-journey-runner.mjs';

const scriptPath = /^(?:\/[a-z0-9_][a-z0-9_.-]*)*\/[a-z0-9_][a-z0-9_.-]*(?:-\*)?\.m?js$/i;
const reserved = /(?:^|[/.])(?:tests?|mocks?|fixtures?|__tests__|node_modules|playwright|e2e|appfoundry|spec)(?:[./-]|$)/i;
const operand = /^(?:[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)*(?:\((?:[a-z_$][\w$]*(?:, ?[a-z_$][\w$]*)*)?\))?|\d+(?:\.\d+)?)$/i;
const fields = ['scenarioId', 'step', 'absent', 'script', 'expression', 'before', 'after', 'operator'];

export function validateWebMutation(plan, binding) {
  assert(binding && Object.keys(binding).every(k => fields.includes(k)), 'Unknown browser mutation property');
  const scenario = plan.scenarios.find(s => s.id === binding.scenarioId);
  const path = scenario && webJourneyOf(scenario);
  const step = path && Number.isSafeInteger(binding.step) && path.steps[binding.step - 1];
  assert(step && (binding.absent === undefined ? step.action === 'assert' :
    step.action === 'observe' && step.target.absent?.some(c => c.key === binding.absent)),
  'Browser mutation needs an exact assertion or absent control in a frozen Web journey');
  assert(typeof binding.script === 'string' && binding.script.length <= 200 &&
    scriptPath.test(binding.script) && !reserved.test(binding.script), 'Expected a local application script pathname');
  assert(['increment', 'negate', 'alter-text'].includes(binding.operator), 'Invalid browser mutation operator');
  const { expression, before = '', after = '' } = binding;
  assert([expression, before, after].every(v => typeof v === 'string' && v.length <= 160 && !/[\0\r\n]/.test(v)),
    'Expected short source fragments');
  const parts = expression.split(/(?:!==|===|<=|>=|<|>)/);
  assert(parts.length <= 2 && parts.every(part => operand.test(part.trim())),
    'Select a simple expression in the served JavaScript');
  return scenario;
}

function instrument(source, { before = '', expression, after = '' }, marker) {
  const context = before + expression + after;
  const offset = source.indexOf(context);
  assert(offset >= 0 && source.indexOf(context, offset + 1) < 0, 'The source expression must be unique');
  const start = offset + before.length, end = start + expression.length;
  return source.slice(0, start) + 'globalThis.' + marker + '((' + source.slice(start, end) + '))' + source.slice(end);
}

// This runs in the browser. The signal carries neither the expression nor
// the captured value. Wrong types and no-op changes cannot earn credit.
function install({ marker, operator, active, origin }) {
  if (globalThis.location.origin !== origin || globalThis.top !== globalThis) return;
  globalThis[marker] = value => {
    let changed;
    if (operator === 'increment' && Number.isFinite(value)) changed = value + 1;
    if (operator === 'negate' && typeof value === 'boolean') changed = !value;
    if (operator === 'alter-text' && typeof value === 'string' && value) changed = value + '!';
    if (changed === undefined || changed === value) {
      console.debug(marker + '-invalid');
      return value;
    }
    console.debug(marker);
    return active ? changed : value;
  };
}

async function trial(adapter, journey, binding, active) {
  const row = { state: 'invalid', loads: 0, hits: 0, sourceHash: null };
  const marker = 'af_' + randomBytes(24).toString('hex');
  const { actor, locale, steps } = journey;
  const { route, state } = steps[0].target;
  let session, broken = false, finished = false;
  try {
    session = await adapter.openJourney({ actor, locale, route, state });
    const { page } = session;
    const { origin, hostname, protocol } = new URL(page.url());
    assert(['localhost', '127.0.0.1', '[::1]'].includes(hostname) && ['http:', 'https:'].includes(protocol));
    const pattern = new RegExp('^' + binding.script.replaceAll('.', '\\.').replace('*', '[a-zA-Z0-9_-]+') + '$');
    page.on('pageerror', () => { broken = true; });
    page.on('console', message => {
      if (finished || message.type() !== 'debug') return;
      if (message.text() === marker) row.hits++;
      if (message.text() === marker + '-invalid') broken = true;
    });
    await page.addInitScript(install, { marker, operator: binding.operator, active, origin });
    await page.route(url => url.origin === origin && pattern.test(url.pathname), async intercepted => {
      try {
        const request = intercepted.request();
        assert(request.method() === 'GET' && request.resourceType() === 'script' && request.frame() === page.mainFrame());
        const response = await intercepted.fetch({ maxRedirects: 0, timeout: 10000 });
        assert(response.status() === 200 && /^(?:text|application)\/(?:java|ecma)script\b/i.test(response.headers()['content-type']));
        const bytes = await response.body();
        const hash = createHash('sha256').update(bytes).digest('hex');
        assert(!row.sourceHash || row.sourceHash === hash);
        row.sourceHash = hash;
        row.loads++;
        const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        await intercepted.fulfill({ response, body: instrument(source, binding, marker) });
      } catch {
        broken = true;
        await intercepted.abort().catch(() => {});
      }
    });
    // The app provides an isolated starting page. Reloading must reproduce
    // this prerequisite in the control session before we can use a mutant.
    await page.reload({ waitUntil: 'load', timeout: 15000 });
    assert.equal(new URL(page.url()).origin, origin);
    try {
      await replayJourney(page, journey);
      row.state = 'passed';
    } catch (error) {
      if (error.journeyStep && ['mismatch', 'unexpected-visible'].includes(error.observation)) {
        row.state = 'failed';
        row.step = error.journeyStep;
        row.reason = error.observation;
        if (error.absent) row.absent = error.absent;
      }
    }
  } catch { broken = true; }
  finally {
    finished = true;
    try { await session?.close(); } catch { broken = true; }
  }
  if (broken) return { state: 'invalid', loads: row.loads, hits: row.hits, sourceHash: row.sourceHash };
  return row;
}

function validateTrial(row) {
  assert(row && ['invalid', 'failed', 'passed'].includes(row.state));
  assert([row.loads, row.hits].every(n => Number.isSafeInteger(n) && n >= 0));
  assert(row.loads ? typeof row.sourceHash === 'string' && /^[a-f0-9]{64}$/.test(row.sourceHash) : row.sourceHash === null);
  const keys = ['state', 'loads', 'hits', 'sourceHash'];
  if (row.state === 'failed') {
    assert(Number.isSafeInteger(row.step) && row.step >= 1 && ['mismatch', 'unexpected-visible'].includes(row.reason));
    keys.push('step', 'reason');
    if (row.reason === 'unexpected-visible') {
      assert(typeof row.absent === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(row.absent));
      keys.push('absent');
    }
  }
  assert.deepEqual(Object.keys(row).sort(), keys.sort());
}

export function webMutationStatus(target, trials) {
  assert(Array.isArray(trials) && trials.length >= 1 && trials.length <= 2, 'Missing browser mutation evidence');
  trials.forEach(validateTrial);
  const [control, mutant] = trials;
  if (control.state !== 'passed') return 'invalid';
  if (!control.loads || !control.hits) return 'unreached';
  if (!mutant || mutant.state === 'invalid' || mutant.sourceHash !== control.sourceHash) return 'invalid';
  if (!mutant.hits) return 'unreached';
  if (mutant.state === 'passed') return 'survived';
  const reason = target.absent ? 'unexpected-visible' : 'mismatch';
  return mutant.step === target.step && mutant.reason === reason && mutant.absent === target.absent ? 'killed' : 'invalid';
}

export async function runWebMutation(adapter, plan, binding) {
  const journey = webJourneyOf(validateWebMutation(plan, binding));
  const control = await trial(adapter, journey, binding, false);
  const trials = [control];
  if (control.state === 'passed' && control.loads && control.hits) trials.push(await trial(adapter, journey, binding, true));
  return { status: webMutationStatus(binding, trials), trials };
}

async function main() {
  const [index, token] = process.argv.slice(2);
  assert(/^[0-7]$/.test(index) && /^[a-f0-9]{64}$/.test(token), 'Invalid Web mutation invocation');
  const plan = JSON.parse(await readFile('.appfoundry/scenarios.json', 'utf8'));
  const binding = JSON.parse(await readFile('.appfoundry/checks.json', 'utf8')).webMutations[index];
  validateWebMutation(plan, binding);
  const adapter = await import('../tests/appfoundry/web-e2e.mjs');
  let result;
  try { result = await runWebMutation(adapter, plan, binding); }
  finally { await adapter.shutdown?.(); }
  const report = { version: 1, token, planHash: digest(plan), bindingHash: digest(binding),
    scenarioId: binding.scenarioId, step: binding.step, ...result };
  if (result.status !== 'killed') process.exitCode = 1;
  console.log('Web mutation', binding.scenarioId, binding.step, result.status);
  await mkdir('test-results/appfoundry', { recursive: true });
  await writeFile('test-results/appfoundry/mutation-' + token + '.json', JSON.stringify(report), { flag: 'wx' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
