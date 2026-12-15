// Also frozen into the application. Only the isolated child loads project code.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as modules from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, driverFor, exercise } from './scenario-runner.mjs';

const production = /^(?!.*(?:^|\/)(?:__tests__|tests?|fixtures?|__mocks__|mocks?|e2e|playwright|maestro|node_modules|appfoundry-kit|dist|build|coverage|test-results)(?:\/|$))(?!.*\.(?:test|spec|fixture|mock|config)\.)(?:[\w@+-][\w@+.-]*\/)*[\w+-][\w+.-]*\.[cm]?[jt]s$/i;
const slug = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function validateMutation(plan, index, binding) {
  const target = plan.mutationTargets[index];
  assert(target && binding?.scenarioId === target.scenarioId, 'Expected application mutation for ' + target?.scenarioId);
  const scenario = plan.scenarios.find(s => s.id === target.scenarioId);
  assert(scenario?.rules?.includes('industry:' + target.rule), 'Application mutation has no matching industry rule');
  if (Object.hasOwn(binding, 'unsupported')) {
    assert(Object.keys(binding).length === 2 && typeof binding.unsupported === 'string' &&
      binding.unsupported.trim().length >= 12 && binding.unsupported.length <= 500, 'Document the unsupported runtime boundary');
    return scenario;
  }
  const { fact, file, expression, operator, action } = binding;
  assert(Object.keys(binding).every(key => ['scenarioId','fact','file','expression','operator','action'].includes(key)) &&
    target.facts.includes(fact) && Object.hasOwn(scenario.expect.facts, fact), 'Select a frozen business fact');
  assert(typeof file === 'string' && file.length <= 300 && production.test(file), 'Mutation requires a production JS/TS module');
  assert(['negate','zero'].includes(operator) && typeof expression === 'string' && expression.length <= 300 &&
    expression.trim() === expression && /[a-z_$]/i.test(expression) && !/[\r\n;`{}]/.test(expression), 'Invalid mutation expression or operator');
  assert(action === undefined || (typeof action === 'string' &&
    scenario.input.given?.filter(step => step === action).length === 1), 'Choose one unambiguous setup action');
  return scenario;
}

// An assertion failure alone is not a kill. The same targeted fact must be
// observed with a different value of the correct type, after a real hit.
function outcome(actual, expected, fact, hits) {
  if (!hits) return 'unreached';
  assert(['accept','deny','reject','exception'].includes(actual.outcome) && actual.facts && actual.effects &&
    typeof actual.effects === 'object' && !Array.isArray(actual.effects) &&
    typeof actual.facts === 'object' && !Array.isArray(actual.facts) &&
    Object.entries(actual.effects).every(([k, v]) => slug.test(k) && ['keep','remove','write','notify'].includes(v)),
    'Malformed mutation observation');
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  assert.deepEqual(Object.keys(actual.facts).sort(), Object.keys(expected.facts).sort());
  for (const [key, value] of Object.entries(actual.facts)) {
    assert(typeof value === typeof expected.facts[key] && (typeof value === 'boolean' || Number.isSafeInteger(value) ||
      (typeof value === 'string' && slug.test(value))), 'Invalid mutation fact');
  }
  return actual.facts[fact] === expected.facts[fact] ? 'survived' : 'killed';
}

async function execute(plan, scenario, binding, source, token) {
  const { file, expression, operator, action, fact } = binding;
  const url = pathToFileURL(resolve(file)).href;
  const marker = '__af_mutation_' + token;
  let enabled = false, hits = 0;
  globalThis[marker] = value => {
    if (!enabled) return value;
    assert(operator === 'negate' ? typeof value === 'boolean' : Number.isFinite(value), 'Mutation type mismatch');
    const mutated = operator === 'negate' ? !value : 0;
    if (mutated !== value) hits++;
    return mutated;
  };
  const hooks = modules.registerHooks({
    load(specifier, context, next) {
      const loaded = next(specifier, context);
      if (specifier !== url) return loaded;
      assert.equal(Buffer.from(loaded.source).toString(), source, 'Source changed during mutation');
      assert.equal(source.split(expression).length, 2, 'Mutation expression must be unique');
      return { ...loaded, source: source.replace(expression, () => 'globalThis.' + marker + '((' + expression + '))') };
    },
  });
  let adapter;
  try {
    const driver = driverFor(plan, scenario);
    adapter = await import(new URL('../tests/appfoundry/' + driver + '.mjs', import.meta.url));
    return await exercise(adapter, plan, scenario, {
      enter(step) { enabled = step === action; },
      leave() { enabled = false; },
      observe: (actual, expected) => outcome(actual, expected, fact, hits),
    });
  } finally {
    enabled = false;
    hooks.deregister();
    delete globalThis[marker];
    await adapter?.shutdown?.();
  }
}

async function main() {
  const [index, token] = process.argv.slice(2);
  assert(/^[01]$/.test(index) && /^[a-f0-9]{64}$/.test(token), 'Invalid mutation invocation');
  const plan = JSON.parse(await readFile('.appfoundry/scenarios.json', 'utf8'));
  const binding = JSON.parse(await readFile('.appfoundry/checks.json', 'utf8')).applicationMutations[index];
  const scenario = validateMutation(plan, index, binding);
  assert(typeof modules.registerHooks === 'function', 'Application mutation requires Node with module.registerHooks');
  const source = await readFile(binding.file, 'utf8');
  const report = { version: 1, token, planHash: digest(plan), bindingHash: digest(binding), sourceHash: digest(source),
    scenarioId: scenario.id, fact: binding.fact, status: 'invalid' };
  try { report.status = await execute(plan, scenario, binding, source, token); }
  catch { /* Never emit customer data, source or arbitrary project exceptions. */ }
  if (report.status !== 'killed') process.exitCode = 1;
  console.log('Application mutation', scenario.id, binding.fact, report.status);
  await mkdir('test-results/appfoundry', { recursive: true });
  await writeFile('test-results/appfoundry/mutation-' + token + '.json', JSON.stringify(report), { flag: 'wx' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
