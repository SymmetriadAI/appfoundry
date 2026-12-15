import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { createController } from '../lib/engine.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { compileScenarios } from '../lib/scenario-plan.mjs';
import { exercise, digest, stepsFor } from '../lib/scenario-runner.mjs';
import { dateNames, replayJourney, rowWithText } from '../lib/web-journey-runner.mjs';
import { checkEntry } from '../lib/feature-probe.mjs';
import { bundlePage } from '../lib/react-prototype.mjs';
import { checkPreviewJourney } from '../lib/stage-prototype.mjs';
import example from '../protocol/brief-v2.example.json' with { type: 'json' };
import sources from '../protocol/brief-v2.sources.json' with { type: 'json' };

const run = { id: 'journeys', protocolVersion: 24, mode: 'new', platforms: ['web'], requirementsPolicy: 2 };
const feature = 'cancel-run';
const initial = 'confirm-cancel';
const date = { daysFromToday: 2, timeZone: 'Asia/Shanghai', formats: ['long','iso'] };
const instant = new Date('2026-12-30T17:10:00Z');
const step = (control, action, extra) => ({ feature, control, action, ...extra });

function project() {
  const brief = structuredClone(example);
  const page = brief.flows[0].features[0].page;
  const target = (key, role, name) => ({ key, state: initial, role, name });
  page.controls = [target('city','textbox','City'), target('date','button','Departure date'),
    { ...target('choice','radio','One way'), critical: true },
    { ...target('proceed','button','Continue'), names: { 'zh-CN': '继续' },
      within: { role: 'group', name: 'Flight', names: { 'zh-CN': '航班' } } }];
  const journey = { id: 'choose', locale: 'en', steps: [
    step('city','fill',{ value: 'Guangzhou' }), step('date','selectDate',{ date: structuredClone(date) }),
    step('choice','check'), step('proceed','observe'),
  ] };
  page.journeys = [journey];
  const cases = [{ id: 'visit', platform: 'web', featureIds: [feature], flowIds: [brief.flows[0].id],
    kind: 'functional', facts: { opened: true } }];
  const compile = () => compileScenarios(run, brief, traceRequirements(brief, run, { cases }), { cases });
  return { brief, page, journey, compile };
}

test('v24 preflight identifies uncovered Web controls, compiles stable references and binds approval', async () => {
  const { brief, page, compile } = project();
  const assess = () => createController().assess_requirements({ ...sources, brief, platforms: ['web'] });
  const review = await assess();
  assert.equal(review.readyForReview, true);
  assert.equal(review.webCoverage.inJourneys, 4);
  assert.equal(review.webCoverage.withControls, 1);
  assert.deepEqual(review.webCoverage.unvisited, []);
  assert.equal(review.webCoverage.journeys[0].id, 'choose');
  const plan = compile();
  const find = plan => plan.scenarios.find(s => s.input.event === 'web-journey');
  assert.equal(find(plan).input.journey.steps[2].target.role, 'radio');
  assert.equal(find(plan).caseId, 'visit');
  assert.equal(find(plan).layer, 'web-e2e');
  page.controls.reverse();
  assert.deepEqual(find(compile()), find(plan));
  page.controls.reverse();
  page.controls[0].name = 'Confirm';
  assert.notEqual(find(compile()).id, find(plan).id);
  assert.notEqual((await assess()).digest, review.digest);
  const previous = { ...run, protocolVersion: 23 };
  assert.throws(() => inspectRequirements(brief, previous), /v24/);
  assert.equal(inspectRequirements(example, previous).webCoverage, undefined);
  assert.deepEqual(inspectRequirements(example, run).webCoverage.missingFeatures, [feature]);
});

test('missing references, unresolved critical controls and invalid path actions fail during preflight', () => {
  for (const [change, error] of [
    [({ page }) => page.controls.pop(), /unknown Web control/],
    [({ page }) => { page.controls[0].key = 'choice'; }, /Duplicate control key/],
    [({ journey }) => journey.steps.splice(2, 1), /Critical controls missing/],
    [({ journey }) => { journey.steps[2].control = 'city'; }, /incompatible/],
    [({ journey }) => journey.steps.pop(), /missing final observation/],
    [({ journey }) => { journey.steps[1].date.timeZone = 'not-a-zone'; }, /time zone/],
    [({ journey }) => { journey.steps[0].selector = '.first'; }, /selector/],
    [({ journey }) => { journey.steps[0].feature = 'elsewhere'; }, /owner feature/],
    [({ page, journey }) => page.journeys.push(journey), /Duplicate Web journey/],
  ]) {
    const input = project();
    change(input);
    assert.throws(input.compile, error);
  }
});

test('date selectors use the specified calendar day across time zones and year boundaries', () => {
  assert.deepEqual(dateNames(date, 'en', instant), ['January 2, 2027', '2027-01-02']);
  assert.deepEqual(dateNames({ ...date, timeZone: 'UTC' }, 'en', instant), ['January 1, 2027', '2027-01-01']);
  assert.deepEqual(dateNames(date, 'zh-CN', instant), ['2027年1月2日', '2027-01-02']);
});

function visibilityProject() {
  const { page, brief, journey } = project();
  const area = { role: 'group', name: 'Overview', names: { 'zh-CN': '总览' } };
  page.controls = [
    { state: initial, key: 'open', role: 'button', name: 'Details', names: { 'zh-CN': '详情' } },
    { state: 'cancelled', key: 'summary', role: 'region', name: 'Summary', names: { 'zh-CN': '摘要' }, within: area },
  ];
  journey.steps = [step('open', 'observe', { absent: ['summary'] }), step('open', 'click'), step('summary', 'observe')];
  const compile = () => inspectRequirements(brief, { ...run, protocolVersion: 26 });
  return { page, brief, journey, compile };
}

test('an absence needs a distinct state, a visible anchor and positive evidence across an action', async () => {
  const { brief, journey, compile } = visibilityProject();
  const report = compile();
  assert.deepEqual(report.webJourneys[0].steps[0].target.absent, [report.entryCases[1]]);
  assert(!report.entryCases[0].absent);
  assert.throws(() => inspectRequirements(brief, run), /protocol v26/);
  const assess = () => createController().assess_requirements({ ...sources, brief, platforms: ['web'] });
  const first = await assess();
  assert(first.digest);
  delete journey.steps[0].absent;
  assert.notEqual((await assess()).digest, first.digest);
  for (const [change, error] of [
    [({ journey }) => { journey.steps[0].absent = ['missing']; }, /unknown companion/],
    [({ journey }) => { journey.steps[0].absent = ['summary', 'summary']; }, /duplicate absent/],
    [({ journey }) => { journey.steps[0].absent = ['open']; }, /observed state/],
    [({ page, journey }) => {
      journey.locale = 'zh-CN';
      Object.assign(page.controls[1], { role: 'button', names: { 'zh-CN': '详情' } });
      delete page.controls[1].within;
    }, /matches its anchor/],
    [({ journey }) => { journey.steps[2] = step('open', 'observe'); }, /must also observe/],
    [({ journey }) => { journey.steps.unshift(step('summary', 'observe')); journey.steps.pop();
      journey.steps.push(step('open', 'observe')); }, /across an action/],
    [({ journey }) => { journey.steps[1].absent = ['summary']; }, /absent/],
    [({ page }) => { page.entry = { role: 'dialog', name: 'Dialog', state: initial }; }, /companions/],
  ]) {
    const spec = visibilityProject();
    change(spec);
    assert.throws(spec.compile, error);
  }
});

test('a destination-only change reruns the incoming journey and skips unrelated paths', () => {
  const { brief, page, journey } = project();
  const flow = structuredClone(brief.flows[0]);
  flow.id = 'read-history';
  const destination = flow.features[0];
  destination.id = 'history';
  destination.page = { id: 'history', route: '/history', states: page.states,
    entry: { state: initial, role: 'button', name: 'Details' } };
  brief.flows.push(flow);
  brief.assurance.rules[0].feature = destination.id;
  page.journeys.push({ ...journey, id: 'open-history', steps: [
    step('proceed', 'click'), { feature: destination.id, action: 'observe' },
  ] });
  const cases = brief.flows.map(f => ({ id: f.id, platform: 'web', featureIds: [f.features[0].id],
    flowIds: [f.id], kind: 'functional', facts: { opened: true } }));
  brief.changedFlowIds = [flow.id];
  const incremental = { ...run, mode: 'incremental' };
  const report = traceRequirements(brief, incremental, { cases });
  const { scenarios } = compileScenarios(incremental, brief, report, { cases });
  assert.deepEqual(scenarios.filter(s => s.input.journey).map(s => s.input.journey.id), ['open-history']);
  assert(!scenarios.some(s => s.input.event === 'case' && s.caseId === brief.flows[0].id));
});

test('React previews check the initial segment in both viewports without following the link', {
  skip: chromiumUnavailable, timeout: 20000,
}, async t => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const { journey, brief, page } = project();
  journey.preview = true;
  journey.steps.splice(0, 2);
  journey.steps[1].action = 'click';
  page.controls.at(-1).role = 'link';
  const target = structuredClone(brief.flows[0].features[0]);
  target.id = 'details';
  target.page = { id: 'details', route: '/details', states: ['ready', ...page.states],
    entry: { role: 'link', name: 'Return', state: 'ready' } };
  brief.flows[0].features.push(target);
  brief.assurance.rules.push({ ...structuredClone(brief.assurance.rules[0]), feature: target.id });
  journey.steps.push({ feature: target.id, action: 'observe' });
  const path = inspectRequirements(brief, run).webJourneys[0];
  const source = 'export default function View(){return <main><input type="radio" aria-label="One way"/>' +
    '<div role="group" aria-label="Flight"><a href="/details">Continue</a></div></main>}';
  const options = { bundle: await bundlePage(source, 'list'), css: '', assets: new Map() };
  const events = [];
  await checkPreviewJourney(browser, options, path, event => events.push(event.message));
  assert.equal(events.length, 2);
  assert(events.every(line => line.includes('2 个控件')));
  await assert.rejects(checkPreviewJourney(browser, { ...options,
    css: '@media(max-width:500px){[role=group]{display:none}}' }, path), /step 2.*found 0/);
  assert.equal(browser.contexts().length, 0);
});

const html = (label = 'January 2, 2027', selected = '2027-01-02') => '<!doctype html><html lang="en"><body>' +
  '<input aria-label="City"><button aria-label="Departure date" onclick="document.querySelector(\'dialog\').showModal()">Pick</button>' +
  '<dialog><button onclick="this.closest(\'dialog\').close();document.querySelector(\'time\').dateTime=\'' + selected + '\'">' + label + ' · ¥320</button></dialog>' +
  '<input type="radio" aria-label="One way"><div role="group" aria-label="Flight"><button>Continue</button></div>' +
  '<script>document.querySelector("button").appendChild(document.createElement("time"))</script></body></html>';

async function web(t) {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: html() }));
  await page.goto('http://localhost/?run=abc');
  return page;
}

test('row labels stay relative to each candidate and preserve duplicate matches across edits',
  { skip: chromiumUnavailable, timeout: 12000 }, async t => {
    const page = await web(t);
    const list = (name, value) => '<section aria-label="' + name + '"><dl>' +
      '<div><dt>Total fees</dt><dd>30</dd></div><div><dt>Total</dt><dd>' + value + '</dd></div></dl></section>';
    await page.setContent(list('Estimate', 175) + list('Receipt', 195));
    const region = page.getByRole('region', { name: 'Receipt' });
    const rows = region.locator('dl > div');
    assert.equal(await rows.filter({ has: region.getByText('Total', { exact: true }) }).count(), 0);
    const total = rowWithText(rows, 'Total');
    assert.equal(await total.count(), 1);
    assert.equal(await total.locator('dd').innerText(), '195');
    assert.throws(() => rowWithText(rows, ' '), /nonempty/);
    assert.throws(() => rowWithText(rows, /total/i), /nonempty/);
    await total.evaluate(row => row.after(row.cloneNode(true)));
    assert.equal(await total.count(), 2);
    await assert.rejects(total.innerText(), /strict mode/);
    await total.evaluateAll(found => found.forEach(row => row.remove()));
    assert.equal(await rows.count(), 1);
    assert.equal(await total.count(), 0);
  });

test('visible result landmarks before a reveal fail even without a heading, in both locales',
  { skip: chromiumUnavailable, timeout: 25000 }, async t => {
    const page = await web(t);
    const spec = visibilityProject();
    for (const [locale, label, scope, result] of [['en', 'Details', 'Overview', 'Summary'], ['zh-CN', '详情', '总览', '摘要']]) {
      spec.journey.locale = locale;
      const [journey] = spec.compile().webJourneys;
      const replay = () => replayJourney(page, journey);
      const render = (attrs, area = scope) => page.setContent(
        '<button onclick="document.querySelector(\'section\').hidden = false">' + label + '</button>' +
        '<div role="group" aria-label="' + area + '"><h2>' + area + '</h2>' +
        '<section aria-label="' + result + '" ' + attrs + '>private detail</section></div>');
      await render('hidden');
      assert.equal(await replay(), 3);
      for (const attrs of ['', 'aria-hidden="true"']) {
        await render(attrs);
        await assert.rejects(replay(), error => error.journeyStep === 1 &&
          /absence 1 expected zero matches, found 1$/.test(error.message) && !error.message.includes('private detail'));
      }
      await render('hidden', 'Other');
      await assert.rejects(replay(), /step 1.*scope 1.*found 0/);
      await render('hidden');
      await page.getByRole('button').evaluate(node => node.removeAttribute('onclick'));
      await assert.rejects(replay(), /step 3.*found 0/);
    }
  });

test('Chromium replays real input and rejects mismatched dynamic names, outcomes, roles and ambiguous regions',
  { skip: chromiumUnavailable, timeout: 35000 }, async t => {
    const page = await web(t);
    const { brief } = project();
    const [journey] = inspectRequirements(brief, run).webJourneys;
    const replay = () => replayJourney(page, journey, { now: instant });
    assert.equal(await replay(), 4);
    assert.equal(await page.getByLabel('City').inputValue(), 'Guangzhou');
    assert.equal(await page.getByRole('radio').isChecked(), true);
    const city = journey.steps[0];
    const checkCity = value => replayJourney(page, { ...journey, steps: [city, { ...city, action: 'value', value }] });
    await page.getByLabel('City').evaluate(input => { input.oninput = () => { input.value += ' (CAN)'; }; });
    assert.equal(await checkCity('Guangzhou (CAN)'), 2);
    await assert.rejects(checkCity('Guangzhou'), /step 2.*field value mismatch/);
    await page.getByLabel('City').evaluate(input => { input.oninput = () => { input.value = ''; }; });
    await assert.rejects(checkCity('Guangzhou'), /step 1.*field is empty/);
    await page.setContent(html('Sat, Jan 2, 2027'));
    await assert.rejects(replay(), /choose step 2.*calendar date.*found 0/);
    await page.setContent(html('2027-01-02', '2027-01-03'));
    await assert.rejects(replay(), /step 2.*selected date mismatch/);
    await page.setContent(html().replace('type="radio"', 'type="button"'));
    await assert.rejects(replay(), /step 3.*found 0/);
    await page.setContent(html() + '<div role="group" aria-label="Flight"><button>Continue</button></div>');
    await assert.rejects(replay(), /step 4.*scope 1.*found 2/);
    await page.setContent('<html lang="zh-CN"><div role="group" aria-label="航班"><button>继续</button></div></html>');
    await checkEntry(page, journey.steps.at(-1).target);
  });

test('the frozen driver owns the actions, closes sessions and never accepts an adapter success claim',
  { skip: chromiumUnavailable, timeout: 20000 }, async t => {
    const page = await web(t);
    const { journey, compile } = project();
    journey.steps.splice(1, 1);
    const plan = compile();
    const scenario = plan.scenarios.find(s => s.input.event === 'web-journey');
    let closed = 0;
    const adapter = {
      open() { assert.fail('must not delegate the assertions'); },
      async openJourney(input) {
        assert.deepEqual(input, { actor: scenario.input.journey.actor, route: '/?run=:runId', locale: 'en', state: initial });
        return { page, close() { closed++; } };
      },
    };
    assert.equal(await exercise(adapter, plan, scenario), digest([scenario.id, ...stepsFor(plan, scenario)]));
    await page.setContent(html() + '<input aria-label="City" value="private">');
    await assert.rejects(exercise(adapter, plan, scenario), error =>
      error.journeyStep === 1 && /step 1.*found 2/.test(error.message) && !error.message.includes('private'));
    assert.equal(closed, 2);
    await assert.rejects(exercise({}, plan, scenario), /openJourney/);
  });
