import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { createController } from '../lib/engine.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { compileScenarios, scenarioCode, sealScenarios } from '../lib/scenario-plan.mjs';
import { paths } from '../lib/stage-files.mjs';
import { minorUnits } from '../lib/web-observations.mjs';
import { replayJourney } from '../lib/web-journey-runner.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };
import sources from '../protocol/brief-v2.sources.json' with { type: 'json' };

const run = { id: 'observations', protocolVersion: 28, mode: 'new', platforms: ['web'], requirementsPolicy: 2 };
const feature = 'cancel-run';
const assertion = (control, read, expect, extra) => ({ action: 'assert', feature, control, read, expect, source: 'prd-1', ...extra });
const price = { read: 'amount', currency: 'CNY', label: 'Order total' };
function project() {
  const brief = structuredClone(example);
  const rule = brief.assurance.rules[0];
  rule.facts = { editable: true, retained: true, extra: 4000 };
  const page = brief.flows[0].features[0].page;
  page.controls = [
    ['origin', 'textbox', 'Origin'], ['keep', 'checkbox', 'Retain'], ['bill', 'complementary', 'Charges'],
  ].map(([key, role, name]) => ({ key, role, name, state: 'confirm-cancel' }));
  const steps = [
    assertion('origin', 'editable', { fact: 'editable' }),
    { feature, control: 'bill', action: 'capture', as: 'base', ...price },
    { feature, control: 'keep', action: 'check' },
    assertion('keep', 'checked', { fact: 'retained' }),
    assertion('bill', 'amount', { fact: 'extra', plus: 'base' }, price),
  ];
  page.journeys = [{ id: 'retain', locale: 'en', steps }];
  const acceptance = { cases: [{ id: 'choose', kind: 'functional', platform: 'web', featureIds: [feature],
    flowIds: [brief.flows[0].id], facts: { retained: true } }] };
  const plan = () => ({ requirements: traceRequirements(brief, run, acceptance), acceptance });
  const compile = () => compileScenarios(run, brief, plan().requirements, acceptance)
    .scenarios.find(s => s.input.event === 'web-journey');
  return { brief, page, rule, steps, compile, plan };
}

test('v28 ties readings to approved facts and includes them in review and frozen identity', async () => {
  const { brief, rule, steps, compile } = project();
  const assess = () => createController().assess_requirements({ ...sources, brief, platforms: ['web'] });
  const review = await assess();
  assert.equal(review.readyForReview, true);
  assert.deepEqual(review.webOutcomes.compared, [{ feature, checks: [
    { journey: 'retain', step: 4, kind: 'fact' }, { journey: 'retain', step: 5, kind: 'delta' },
  ] }]);
  const { observations } = review.webCoverage.journeys[0];
  assert.deepEqual(observations.map(o => [o.step, o.read]), [[1, 'editable'], [2, 'amount'], [4, 'checked'], [5, 'amount']]);
  assert.deepEqual(observations[3].expect, { fact: 'extra', plus: 'base' });
  assert(!JSON.stringify(observations).includes('4000'));
  const first = compile();
  assert.equal(first.input.journey.steps[4].expected, 4000);
  rule.facts.extra = 4200;
  assert.notEqual(compile().id, first.id);
  assert.notEqual((await assess()).digest, review.digest);
  rule.exceptions[0].facts = { extra: 1000 };
  steps[4].expect.edge = 1;
  assert.equal(compile().input.journey.steps[4].expected, 1000);
  rule.journeys = [{ id: 'retry', actor: 'operator', given: ['saved'], event: 'retry', outcome: 'accept',
    effects: {}, facts: { extra: 2000 } }];
  steps[4].expect = { fact: 'extra', history: 'retry', plus: 'base' };
  assert.equal(compile().input.journey.steps[4].expected, 2000);
  rule.journeys[0].actor = 'guest';
  assert.throws(compile, /history for this actor/);
});

test('untrusted input cannot inject expectations or count passive or ill-typed comparisons', () => {
  for (const [change, error] of [
    [({ steps }) => { steps[4].expected = 4200; }, /expected/],
    [({ steps }) => { steps[4].expect = { literal: 4200 }; }, /expect/],
    [({ steps }) => { steps[0].source = 'prd-97'; }, /source must trace/],
    [({ brief }) => { brief.assurance.links.find(l => l.source === 'prd-1').targets = ['cancel-runs']; }, /source must trace/],
    [({ steps }) => { steps[4].expect.fact = 'undeclared'; }, /missing approved fact/],
    [({ steps }) => { steps[4].expect = { fact: 'extra', history: 'test', edge: 1 }; }, /either a history/],
    [({ steps }) => { steps[0].expect.fact = 'extra'; }, /incompatible fact/],
    [({ steps }) => { steps[0].read = 'checked'; }, /choice/],
    [({ steps }) => { delete steps[4].currency; }, /currency/],
    [({ steps }) => { steps[4].currency = 'USD'; }, /currency/],
    [({ steps }) => { steps[4].expect.plus = 'missing'; }, /earlier capture/],
    [({ steps }) => { steps[4].expect = { fact: 'extra' }; }, /unused capture/],
    [({ steps }) => { steps.splice(1, 0, steps[1]); }, /duplicate capture/],
    [({ steps }) => { steps.splice(2, 0, steps[4]); }, /across an action/],
    [({ steps }) => { steps.splice(2, 1); }, /needs an action/],
    [({ steps }) => { steps.push(steps[1]); }, /final observation/],
    [({ page }) => { page.entry = { role: 'status', state: 'cancelled', name: 'State' }; }, /companions/],
  ]) {
    const input = project();
    change(input);
    assert.throws(input.compile, error);
  }
  const { brief, page, steps } = project();
  const old = () => inspectRequirements(brief, { ...run, protocolVersion: 27 });
  assert.throws(old, /v28/);
  page.controls.pop();
  steps.pop();
  steps.splice(1, 1);
  assert.throws(old, /v28/);
  assert(!scenarioCode({ ...run, protocolVersion: 27 }).includes(paths.webObservations));
});

test('unchanged paths never bind observations to source IDs from a later change', () => {
  const { brief } = project();
  delete brief.assurance;
  brief.changedFlowIds = ['elsewhere'];
  const report = inspectRequirements(brief, { ...run, mode: 'incremental' });
  assert.equal(report.webCoverage.journeys[0].inactive, true);
  assert(!report.webJourneys);
  assert.deepEqual(report.webOutcomes, { features: 0, unmapped: [], unvisited: [], noComparison: [], compared: [] });
  brief.changedFlowIds = [brief.flows[0].id];
  assert.throws(() => inspectRequirements(brief, { ...run, mode: 'incremental' }), /source must trace/);
});

test('a mapped feature needs a post-action comparison even if the worker checks prerequisites', () => {
  const { brief, steps, page } = project();
  const read = () => inspectRequirements(brief, run).webOutcomes;
  steps.splice(1, steps.length - 1, steps[2], { feature, action: 'observe', control: 'bill' });
  assert.deepEqual(read(), { features: 1, unmapped: [], unvisited: [], noComparison: [feature], compared: [] });
  steps.push({ feature, action: 'value', control: 'origin', value: 'Chengdu' });
  assert.deepEqual(read().compared[0].checks, [{ journey: 'retain', step: 4, kind: 'literal' }]);
  delete page.journeys;
  assert.deepEqual(read().unvisited, [feature]);
  delete page.controls;
  assert.deepEqual(read().unmapped, [feature]);
});

test('currency is exact, in integer minor units and rejects unsafe or ambiguous displays', () => {
  for (const [text, currency, amount] of [
    ['CNY 1,532.04', 'CNY', 153204], ['¥530', 'CNY', 53000], ['￥0.1', 'CNY', 10],
    ['-$400', 'USD', -40000], ['€4.23', 'EUR', 423],
  ]) assert.equal(minorUnits(text, currency), amount);
  for (const text of ['$530', '530', '¥0.001', '¥520 or ¥530', '¥53,00', '¥1e2', '¥90071992547410.02', '¥01']) {
    assert.equal(minorUnits(text, 'CNY'), undefined);
  }
});

test('the sealed worker reads real prices, editing state and choices without consulting adapter assertions',
  { skip: chromiumUnavailable, timeout: 30000 }, async t => {
    const { brief, plan } = project();
    const cwd = await mkdtemp(join(tmpdir(), 'af-web-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(join(cwd, '.appfoundry'));
    await sealScenarios(cwd, run, brief, plan());
    for (const file of scenarioCode(run)) await readFile(join(cwd, file));
    await copyFile(new URL('../lib/feature-probe.mjs', import.meta.url), join(cwd, paths.featureProbe));
    const worker = await import(pathToFileURL(join(cwd, paths.scenarioRunner)));
    const inventory = JSON.parse(await readFile(join(cwd, paths.scenarioPlan), 'utf8'));
    const scenario = inventory.scenarios.find(s => s.input.event === 'web-journey');
    const browser = await launchChromium();
    t.after(() => browser.close());
    let priceAfter = '¥570', field = '', duplicate = '', closed = 0;
    const adapter = {
      async openJourney({ actor, locale, route, state, ...rest }) {
        assert.deepEqual({ actor, locale, route, state, ...rest }, {
          actor: 'operator', locale: 'en', route: '/?run=:runId', state: 'confirm-cancel',
        });
        const page = await browser.newPage();
        const body = '<input aria-label="Origin" ' + field + '><input type="checkbox" aria-label="Retain" ' +
          'onchange="document.querySelector(\'strong\').textContent=\'' + priceAfter + '\'">' +
          '<aside aria-label="Charges"><div>Tax ¥100</div><div><span>Order total</span><strong>¥530</strong></div>' +
          '<div style="opacity:0">Order total ¥570</div>' + duplicate + '</aside><div>Order total ¥570</div>';
        await page.route('http://localhost/**', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body }));
        await page.goto('http://localhost/?run=abc');
        return { page, close: async () => { closed++; await page.close(); } };
      },
      open: () => assert.fail('application cannot certify a worker reading'),
    };
    const exercise = () => worker.exercise(adapter, inventory, scenario);
    assert.equal(await exercise(), worker.digest([scenario.id, { input: scenario.input, expect: scenario.expect }]));
    priceAfter = '¥569.99';
    await assert.rejects(exercise, e => e.journeyStep === 5 && e.observation === 'mismatch' && !/569|530|570/.test(e.message));
    duplicate = '<div>Order total ¥570</div>';
    await assert.rejects(exercise, e => e.journeyStep === 2 && e.observation === 'unreadable');
    duplicate = '';
    field = 'readonly';
    await assert.rejects(exercise, e => e.journeyStep === 1 && e.observation === 'mismatch');
    assert.equal(closed, 4);
  });

test('retained field values compare across real navigation, stay private and never leak into later journeys',
  { skip: chromiumUnavailable, timeout: 20000 }, async t => {
    const { brief, page, steps } = project();
    const flow = structuredClone(brief.flows[0]);
    flow.id = 'review';
    const destination = flow.features[0];
    destination.id = 'review-run';
    destination.page = { id: 'review', route: '/review', states: ['confirm-cancel'],
      controls: [{ key: 'result', name: 'Selection', role: 'status', state: 'confirm-cancel' }] };
    delete destination.machine;
    destination.kind = 'view';
    destination.decisions = { empty: { source: 'confirmed', value: 'Show empty' }, failure: { source: 'confirmed', value: 'Show failure' } };
    brief.flows.push(flow);
    brief.assurance.links.push({ source: 'prd-4', targets: [destination.id] });
    brief.assurance.rules.push({ feature: destination.id, entity: 'review', access: { operator: 'allow' },
      effects: {}, exceptions: brief.assurance.rules[0].exceptions });
    page.controls[1].role = 'button';
    steps.splice(0, steps.length,
      { feature, action: 'capture', as: 'prior', read: 'value', control: 'origin' },
      { feature, action: 'click', control: 'keep' },
      { ...assertion('result', 'text', { sameAs: 'prior' }), feature: destination.id, source: 'prd-4' });
    const { webJourneys: [path], webOutcomes } = inspectRequirements(brief, run);
    assert.deepEqual(webOutcomes.noComparison, [feature]);
    assert.deepEqual(webOutcomes.compared, [{ feature: destination.id, checks: [
      { journey: 'retain', step: 3, kind: 'sameAs' },
    ] }]);
    assert.deepEqual(path.flowIds, [brief.flows[0].id, 'review']);
    const browser = await launchChromium();
    t.after(() => browser.close());
    const tab = await browser.newPage();
    let type = 'text', actual = 'private-example';
    await tab.route('http://localhost/**', r => r.fulfill({ contentType: 'text/html; charset=utf-8',
      body: r.request().url().endsWith('/review')
        ? '<div role="status" aria-label="Selection">' + actual + '</div>'
        : '<input type="' + type + '" aria-label="Origin" value="private-example"><button onclick="location.assign(\'/review\')">Retain</button>' }));
    const replay = async () => {
      await tab.goto('http://localhost/?run=abc');
      return replayJourney(tab, path);
    };
    assert.equal(await replay(), 3);
    actual = 'other-private-value';
    await assert.rejects(replay, e => e.observation === 'mismatch' && e.journeyStep === 3 && !/private/.test(e.message));
    type = 'password';
    await assert.rejects(replay, e => e.journeyStep === 1 && !e.observation && !/private/.test(e.message));
  });

test('calendar comparisons retain the actual day across formats and reject misleading dates',
  { skip: chromiumUnavailable, timeout: 20000 }, async t => {
    const { brief, page, steps } = project();
    const [button, choice, destination] = page.controls;
    button.role = 'button';
    destination.role = 'status';
    steps.splice(0, steps.length,
      { feature, action: 'capture', read: 'date', as: 'selected', control: button.key },
      { feature, action: 'check', control: choice.key },
      assertion(destination.key, 'date', { sameAs: 'selected' }));
    const compile = () => inspectRequirements(brief, run).webJourneys[0];
    const path = compile();
    steps[2].expect = { fact: 'extra' };
    assert.throws(compile, /sameAs comparison/);
    steps[2].expect = { sameAs: 'selected' };
    steps[2].read = 'text';
    assert.throws(compile, /incompatible capture/);
    const browser = await launchChromium();
    t.after(() => browser.close());
    const tab = await browser.newPage();
    const day = (iso, text) => '<time datetime="' + iso + '">' + text + '</time>';
    const actual = day('2028-02-29', 'Feb 29, 2028');
    let result = actual, start = day('2028-02-29', 'February 29, 2028');
    await tab.route('http://localhost/**', r => r.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<button aria-label="Origin">' + start + '</button><input type="checkbox" aria-label="Retain">' +
        '<span role="status" aria-label="Charges">' + result + '</span>' }));
    const replay = async () => {
      await tab.goto('http://localhost/?run=abc');
      return replayJourney(tab, path);
    };
    assert.equal(await replay(), 3);
    result = day('2028-03-01', 'Mar 1, 2028');
    await assert.rejects(replay, e => e.journeyStep === 3 && e.observation === 'mismatch' && !e.message.includes('2028'));
    for (result of [day('2028-02-29', 'Mar 1, 2028'), day('2028-02-30', '2028-02-30'), actual + actual,
      day('2028-02-29T00:00:00Z', 'Feb 29, 2028'), 'Unknown<span hidden>' + actual + '</span>']) {
      await assert.rejects(replay, e => e.observation === 'unreadable' && e.journeyStep === 3);
    }
    path.locale = 'zh-CN';
    start = day('2028-02-29', '2028年2月29日');
    result = day('2028-02-29', '2028-02-29');
    assert.equal(await replay(), 3);
  });
