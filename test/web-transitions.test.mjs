import assert from 'node:assert/strict';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { inspectRequirements } from '../lib/requirements.mjs';
import { replayJourney } from '../lib/web-journey-runner.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };

const run = { protocolVersion: 28, mode: 'new', platforms: ['web'], requirementsPolicy: 2 };
const feature = 'cancel-run';
const source = 'prd-1';
const observe = (control, absent) => ({ feature, control, action: 'observe', ...(absent && { absent: [absent] }) });
const click = (control, from, event) => ({ feature, control, action: 'click', transition: { from, event, source } });
function project() {
  const brief = structuredClone(example);
  const { page } = brief.flows[0].features[0];
  const rule = brief.assurance.rules[0];
  rule.observable.running = 'running';
  page.states.push('running');
  page.controls = [
    { key: 'start', role: 'button', name: 'Cancel', state: 'running' },
    { key: 'confirm', role: 'button', name: 'Confirm', state: 'confirm-cancel' },
    { key: 'result', role: 'heading', name: 'Cancelled', state: 'cancelled' },
  ];
  const steps = [
    observe('start', 'confirm'), click('start', 'running', 'open'),
    observe('confirm', 'result'), click('confirm', 'confirm-cancel', 'confirm'), observe('result'),
  ];
  page.journeys = [{ id: 'confirm-once', locale: 'en', steps }];
  const inspect = (config = run) => inspectRequirements(brief, config);
  return { brief, page, rule, steps, inspect };
}

test('approval binds observable machine edges to exact before/after witnesses', () => {
  const { inspect, steps } = project();
  const report = inspect();
  assert.deepEqual(report.webOutcomes.compared[0].checks.map(c => [c.step, c.kind]),
    [[2, 'transition'], [3, 'appeared'], [4, 'transition'], [5, 'appeared']]);
  const summary = report.webCoverage.journeys[0];
  assert.deepEqual(summary.transitions, [
    { step: 2, feature, from: 'running', event: 'open', to: 'confirm-cancel', source, before: 1, change: 'appeared' },
    { step: 4, feature, from: 'confirm-cancel', event: 'confirm', to: 'cancelled', source, before: 3, change: 'appeared' },
  ]);
  assert(!Object.hasOwn(steps[1].transition, 'to'));
  assert.equal(report.webJourneys[0].steps[3].transition.to, 'cancelled');
  assert.throws(() => inspect({ ...run, protocolVersion: 27 }), /v28/);
  steps[4].absent = ['confirm'];
  delete steps[2].absent;
  assert.equal(inspect().webCoverage.journeys[0].transitions[1].change, 'disappeared');
  assert.equal(inspect().webOutcomes.compared[0].checks.at(-1).kind, 'disappeared');
});

test('machine bindings reject phantom transitions, rejected events, stale witnesses and skipped edges', () => {
  for (const [change, problem] of [
    [({ steps }) => { steps[1].transition.to = 'cancelled'; }, /to/],
    [({ steps }) => { steps[1].transition.event = 'confirm'; }, /accepted machine change/],
    [({ steps }) => { steps[1].transition.event = 'nonexistent'; }, /accepted machine change/],
    [({ steps }) => { steps[1].transition.source = 'prd-89'; }, /source must trace/],
    [({ steps }) => { delete steps[0].absent; }, /prove a visible change/],
    [({ steps }) => { steps[1].transition.event = 'finish'; }, /mapped destination/],
    [({ rule }) => { rule.observable.running = null; }, /source state/],
    [({ steps }) => { steps[3].transition.from = 'running'; }, /discontinuous/],
    [({ steps }) => { delete steps[3].transition; }, /without a transition/],
    [({ steps }) => { steps.splice(1, 0, { feature, control: 'start', action: 'click' }); }, /prove a visible change/],
  ]) {
    const input = project();
    change(input);
    assert.throws(() => input.inspect(), problem);
  }
});

test('a persistent field needs an actual change in the same measured property', () => {
  const { rule, page, steps, inspect } = project();
  rule.facts = { locked: false, unlocked: true };
  const field = { role: 'textbox', name: 'Reason' };
  page.controls.push({ ...field, key: 'before', state: 'running' }, { ...field, key: 'after', state: 'confirm-cancel' });
  const read = (control, fact) => ({ feature, control, action: 'assert', source, read: 'editable', expect: { fact } });
  steps.splice(0, steps.length, read('before', 'locked'), steps[1], read('after', 'unlocked'));
  assert.equal(inspect().webCoverage.journeys[0].transitions[0].change, 'changed');
  rule.facts.unlocked = false;
  assert.throws(() => inspect(), /prove a visible change/);
  rule.facts.unlocked = true;
  page.controls.at(-1).name = 'Other field';
  assert.throws(() => inspect(), /prove a visible change/);
});

test('a stale result on either side of the interaction fails at its own witness in Chromium',
  { skip: chromiumUnavailable, timeout: 18000 }, async t => {
    const { steps, inspect } = project();
    steps[4].absent = ['confirm'];
    const path = inspect().webJourneys[0];
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage();
    let early = false, stale = false;
    await page.route('http://localhost/**', r => r.fulfill({ contentType: 'text/html', body:
      '<button onclick="document.querySelectorAll(\'button\')[1].hidden=false">Cancel</button>' +
      '<button hidden onclick="document.querySelector(\'h1\').hidden=false;this.hidden=' + !stale + '">Confirm</button>' +
      '<h1 ' + (early ? '' : 'hidden') + '>Cancelled</h1>' }));
    const replay = async () => {
      await page.goto('http://localhost/?run=one');
      return replayJourney(page, path);
    };
    assert.equal(await replay(), 5);
    early = true;
    await assert.rejects(replay, e => e.journeyStep === 3 && e.observation === 'unexpected-visible');
    early = false;
    stale = true;
    await assert.rejects(replay, e => e.journeyStep === 5 && e.observation === 'unexpected-visible');
  });

function repeatable() {
  const sample = project();
  const { page, steps } = sample;
  page.interaction = { initial: 'running', transitions: [
    { from: 'running', event: 'expand', to: 'confirm-cancel' },
    { from: 'confirm-cancel', event: 'dismiss', to: 'running' },
  ] };
  const change = (key, from, event) => ({ feature, control: key, action: 'click',
    transition: { model: 'page', from, event, source } });
  const cycle = () => [
    change('start', 'running', 'expand'), observe('confirm', 'start'),
    change('confirm', 'confirm-cancel', 'dismiss'), observe('start', 'confirm'),
  ];
  steps.splice(0, steps.length, observe('start', 'confirm'), ...cycle(), ...cycle());
  return sample;
}

test('repeatable interactions cover each UI edge without changing the business decision table', () => {
  const { inspect } = repeatable();
  const report = inspect();
  assert.deepEqual(report.rows[0].scenarios, project().inspect().rows[0].scenarios);
  assert.deepEqual(report.webCoverage.journeys[0].transitions.map(t => [t.model, t.from, t.to]),
    Array(2).fill([['page', 'running', 'confirm-cancel'], ['page', 'confirm-cancel', 'running']]).flat());
  assert(!report.rows[0].scenarios.some(s => s.event === 'expand'));
  assert.throws(() => inspect({ ...run, protocolVersion: 27 }), /v28/);
  for (const [change, reason] of [
    [({ page }) => { page.interaction.initial = 'cancelled'; }, /initial interaction state/],
    [({ page }) => { page.interaction.transitions.push(page.interaction.transitions[0]); }, /ambiguous interaction/],
    [({ page }) => { page.interaction.transitions.push({ from: 'cancelled', event: 'close', to: 'running' }); },
      /missing a witnessed interaction/],
    [({ page }) => { delete page.journeys; }, /missing a witnessed interaction/],
    [({ steps }) => { delete steps[5].transition.model; }, /discontinuous/],
    [({ steps }) => { steps[1].transition.source = 'prd-99'; }, /source must trace/],
    [({ steps }) => { delete steps[0].absent; delete steps[2].absent; }, /prove a visible change/],
  ]) {
    const item = repeatable();
    change(item);
    assert.throws(() => item.inspect(), reason);
  }
});

test('the browser checks a second cycle from the restored state', {
  skip: chromiumUnavailable, timeout: 20000,
}, async t => {
  const path = repeatable().inspect().webJourneys[0];
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let stale = false;
  await page.route('http://localhost/**', r => r.fulfill({ contentType: 'text/html',
    body: '<button id="begin">Cancel</button><button id="next" hidden>Confirm</button>' +
      '<script>let count=0;begin.onclick=()=>{next.hidden=false;begin.hidden=!(++count===2&&' + stale + ')};' +
      'next.onclick=()=>{next.hidden=true;begin.hidden=false}</script>' }));
  const replay = async () => {
    await page.goto('http://localhost/?run=example');
    return replayJourney(page, path);
  };
  assert.equal(await replay(), 9);
  stale = true;
  await assert.rejects(replay, e => e.journeyStep === 7 && e.observation === 'unexpected-visible');
});
