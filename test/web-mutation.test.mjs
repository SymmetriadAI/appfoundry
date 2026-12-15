import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { applicationChecks, compareMutation } from '../lib/scenario-checks.mjs';
import { paths } from '../lib/stage-files.mjs';
import { runWebMutation, validateWebMutation, webMutationStatus } from '../lib/web-mutation.mjs';

const run = { protocolVersion: 28, platforms: ['web'], requirementsPolicy: 2, id: 'order-tests', checkpoint: 'abc' };
const target = (id, role, name) => ({ id, role, name, feature: 'receipt', state: 'ready', route: '/orders', pageId: 'orders' });
const button = target('confirm', 'button', 'Confirm');
const stale = { ...target('old', 'heading', 'Previous receipt'), key: 'old' };
const journey = { id: 'buy', locale: 'en', actor: 'customer', steps: [
  { action: 'observe', target: stale },
  { action: 'click', target: button },
  { action: 'assert', read: 'amount', currency: 'USD', source: 'prd-1', expect: { fact: 'total' },
    expected: 1700, target: target('total', 'status', 'Total') },
  { action: 'observe', target: { ...button, absent: [stale] } },
] };
const scenarioId = 'sc-test-receipt';
const plan = { scenarios: [{ id: scenarioId, layer: 'web-e2e', input: { event: 'web-journey', journey } }] };
const binding = { scenarioId, step: 3, script: '/assets/cart-*.js', expression: 'price.extra', operator: 'increment' };
const staleBinding = { ...binding, step: 4, absent: 'old', expression: 'state.approved', operator: 'negate' };

test('browser challenges only target a specific frozen business assertion and constrained source expression', () => {
  assert.equal(validateWebMutation(plan, binding), plan.scenarios[0]);
  assert.equal(validateWebMutation(plan, staleBinding), plan.scenarios[0]);
  for (const edit of [
    { scenarioId: 'other' }, { step: 2 }, { step: 4 }, { step: 4, absent: 'wrong' }, { absent: 'old' },
    { script: '/assets/../tests.js' }, { script: '//remote/a.js' }, { script: '/tests/checkout.js' },
    { script: '/assets/*.js' }, { script: 'http://localhost/cart.js' }, { script: '/app.js?secret=' },
    { operator: 'replace' }, { expression: 'foo; x()' }, { expression: '' }, { expression: 'a + b' },
    { before: 1 }, { after: '\n' }, { arbitrary: 'code' },
  ]) assert.throws(() => validateWebMutation(plan, { ...binding, ...edit }));
});

test('the host recomputes detection from consistent trials', () => {
  const control = { state: 'passed', loads: 1, sourceHash: 'a'.repeat(64), hits: 1 };
  const detected = { ...control, state: 'failed', reason: 'mismatch', step: 3 };
  assert.equal(webMutationStatus(binding, [control, detected]), 'killed');
  assert.equal(webMutationStatus(binding, [control, { ...detected, sourceHash: 'b'.repeat(64) }]), 'invalid');
  assert.equal(webMutationStatus(binding, [control, { ...detected, hits: 0 }]), 'unreached');
  assert.equal(webMutationStatus(binding, [detected, detected]), 'invalid');
  assert.equal(webMutationStatus(staleBinding, [control, { ...detected, step: 4, reason: 'unexpected-visible', absent: 'wrong' }]), 'invalid');
  assert.throws(() => webMutationStatus(binding, [control, { ...detected, raw: 'private' }]));
});

const source = [
  'const price = { base: 12, extra: 5, unused: 28 };',
  'const state = { approved: true, note: "private-example" };',
  'function later() { return price.unused; }',
  'document.querySelector("button").onclick = () => {',
  '  document.querySelector("output").textContent = "$" + (price.base + price.extra);',
  '  document.querySelector("h2").hidden = state.approved;',
  '  document.querySelector("p").textContent = state.note;',
  '};',
].join('\n');
const html = '<button>Confirm</button><h2>Previous receipt</h2><p></p><output aria-label="Total"></output>' +
  '<script src="/assets/cart-zE1_A.js"></script>';
async function app(t) {
  const server = createServer((req, res) => {
    const script = req.url === '/assets/cart-zE1_A.js';
    res.writeHead(200, { 'Content-Type': script ? 'application/javascript' : 'text/html' });
    res.end(script ? source : html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('a mutation must execute, change the value and fail the intended step with a healthy control',
  { skip: chromiumUnavailable, timeout: 35000 }, async t => {
    const origin = await app(t);
    const browser = await launchChromium();
    t.after(() => browser.close());
    let opened = 0, closed = 0;
    const adapter = { async openJourney({ route, ...options }) {
      assert.deepEqual(options, { state: 'ready', locale: 'en', actor: 'customer' });
      const page = await browser.newPage();
      opened++;
      await page.goto(origin + route);
      return { page, close: async () => { closed++; await page.close(); } };
    } };
    for (const [edit, status] of [
      [{}, 'killed'], [staleBinding, 'killed'],
      [{ expression: 'state.note', operator: 'alter-text' }, 'survived'],
      [{ expression: 'price.unused' }, 'unreached'],
      [{ script: '/absent.js' }, 'unreached'],
      [{ ...staleBinding, expression: 'price.extra', operator: 'increment' }, 'invalid'],
      [{ expression: 'price.extra', operator: 'negate' }, 'invalid'],
      [{ expression: 'document' }, 'invalid'],
      [{ expression: 'price.extra', before: 'price.base + ', after: ');' }, 'killed'],
    ]) {
      const report = await runWebMutation(adapter, plan, { ...binding, ...edit });
      assert.equal(report.status, status, JSON.stringify({ edit, report }));
      assert(!JSON.stringify(report).includes('private-example'));
      assert.equal(opened, closed);
    }
    const broken = structuredClone(plan);
    broken.scenarios[0].input.journey.steps[2].expected = 9999;
    const bad = await runWebMutation(adapter, broken, binding);
    assert.equal(bad.status, 'invalid');
    assert.equal(bad.trials.length, 1);
    assert.equal(await (await fetch(origin + '/assets/cart-zE1_A.js')).text(), source);
  });

test('the frozen mutation executable and host verify the plan, target, session token and both trials',
  { skip: chromiumUnavailable, timeout: 20000 }, async t => {
    const origin = await app(t);
    const cwd = await mkdtemp(join(tmpdir(), 'af-browser-challenge-'));
    t.after(() => rm(cwd, { force: true, recursive: true }));
    await mkdir(join(cwd, '.appfoundry'));
    await mkdir(join(cwd, 'tests/appfoundry'), { recursive: true });
    for (const path of [paths.webJourneyRunner, paths.webObservations, paths.featureProbe, paths.scenarioRunner, paths.webMutationRunner]) {
      await copyFile(new URL('../lib/' + path.split('/').at(-1), import.meta.url), join(cwd, path));
    }
    const launcher = new URL('../lib/browser-host.mjs', import.meta.url);
    await writeFile(join(cwd, 'tests/appfoundry/web-e2e.mjs'), [
      'import { launchChromium } from ' + JSON.stringify(launcher.href),
      'export async function openJourney({ route }) {',
      '  const browser = await launchChromium();',
      '  const page = await browser.newPage();',
      '  await page.goto(' + JSON.stringify(origin) + ' + route);',
      '  return { page, close: () => browser.close() };',
      '}',
    ].join('\n'));
    const manifest = { checks: [], webMutations: [binding] };
    await writeFile(join(cwd, paths.checks), JSON.stringify(manifest));
    await writeFile(join(cwd, paths.scenarioPlan), JSON.stringify(plan));
    await assert.rejects(applicationChecks(cwd, { ...run, protocolVersion: 27 }, manifest), /v28/);
    await assert.rejects(applicationChecks(cwd, run, { ...manifest, webMutations: [binding, binding] }), /duplicate/);
    const [spec] = await applicationChecks(cwd, run, manifest);
    assert.equal(spec.baseline, 'scenarios-web-e2e');
    await promisify(execFile)(process.execPath, spec.args, { cwd, timeout: 15000 });
    const report = JSON.parse(await readFile(join(cwd, spec.path), 'utf8'));
    const proof = compareMutation(spec, report);
    assert.equal(proof.status, 'killed');
    assert.equal(proof.journeyId, 'buy');
    assert.equal(proof.trials[0].sourceHash, proof.trials[1].sourceHash);
    assert.throws(() => compareMutation(spec, { ...report, status: 'survived' }), /evidence/);
    assert.throws(() => compareMutation(spec, { ...report, planHash: 'other' }), /evidence/);
    assert.throws(() => compareMutation(spec, { ...report, trials: report.trials.slice(0, 1) }), /evidence/);
    const [later] = await applicationChecks(cwd, run, manifest);
    assert.throws(() => compareMutation(later, report), /evidence/);
  });
