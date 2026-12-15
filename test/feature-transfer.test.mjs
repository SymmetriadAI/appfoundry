import assert from 'node:assert/strict';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { observeFeature } from '../lib/feature-probe.mjs';
import { traceRequirements } from '../lib/requirements.mjs';
import { replayJourney } from '../lib/web-journey-runner.mjs';

const field = name => ({ role: 'status', name, read: 'text' });
const transfer = {
  feature: 'ticket', state: 'selected', carry: [
    { key: 'flight', from: { ...field('Flight'), depth: 2 }, to: field('Selected flight') },
    { key: 'date', from: { depth: 0, role: 'textbox', name: 'Departure', read: 'value' }, to: field('Date') },
    { key: 'price', from: field('Price'), to: field('Total') },
  ],
};
const entry = {
  state: 'expanded', role: 'button', name: 'Book',
  within: [{ role: 'region', name: 'Results' }, { role: 'group', name: 'Flight ${flight}' }, { role: 'group', name: 'Economy' }],
  transfer,
};
const feature = (id, route, state) => ({
  id, title: id, expected: 'Keep the selection', kind: 'action', needs: [1], steps: [1], edges: [1],
  decisions: { duplicates: { source: 'default', value: 'One selection' }, failure: { source: 'default', value: 'Keep the previous selection' } },
  page: { id, route, states: [state] },
});
function plan(change = () => {}, protocolVersion = 22) {
  const from = feature('fares', '/results', 'expanded');
  const to = feature('ticket', '/book/:id', 'selected');
  from.page.entry = structuredClone(entry);
  from.page.controls = [{ role: 'textbox', name: 'Departure', state: 'expanded' }];
  change(from.page, to.page);
  const brief = { version: 2, audiences: [{ id: 'visitor', name: 'Traveler', needs: ['Book a fare'] }],
    flows: [{ id: 'choose', platform: 'web', audienceId: 'visitor', trigger: 'Open results', steps: ['Choose a flight'],
      success: 'See the ticket', edgeCases: ['Seat unavailable'], features: [from, to] }] };
  return traceRequirements(brief, { mode: 'new', protocolVersion, platforms: ['web'] }, {
    cases: [{ id: 'reserve', kind: 'functional', platform: 'web', flowIds: ['choose'], featureIds: ['fares', 'ticket'] }],
  });
}

function bookingPlan(change, version) {
  return plan((from, to) => {
    from.journeys = [{ id: 'reserve-flight', locale: 'en', steps: [
      { feature: 'fares', action: 'click', parameters: { flight: 'AB123' } },
      { feature: 'ticket', action: 'observe' },
    ] }];
    to.entry = { state: 'selected', role: 'button', name: 'Pay' };
    change(from.journeys[0].steps);
  }, version);
}

function bookingPath(change = () => {}) {
  return bookingPlan(change, 24).webJourneys[0];
}

test('a verified transfer belongs to its source and does not double count the destination', () => {
  assert.equal(bookingPlan(() => {}, 27).webOutcomes, undefined);
  assert.deepEqual(bookingPlan(() => {}, 28).webOutcomes, {
    features: 2, unmapped: [], unvisited: [], noComparison: ['ticket'],
    compared: [{ feature: 'fares', checks: [{ journey: 'reserve-flight', step: 1, kind: 'transfer' }] }],
  });
});

test('journeys reject unbound records and impossible continuation after a transfer', () => {
  assert.throws(() => bookingPath(steps => { delete steps[0].parameters; }), /unbound/);
  assert.throws(() => bookingPath(steps => { steps[0].parameters.extra = 'test'; }), /unused/);
  assert.throws(() => bookingPath(steps => { steps[1].feature = 'fares'; }), /destination/);
});

test('entry compilation validates paths, capture depth, destination state and unique field bindings', () => {
  assert.deepEqual(plan().entryCases[0].destination, { pageId: 'ticket', route: '/book/:id' });
  for (const [modify, expected] of [
    [p => { p.entry.transfer.feature = 'unknown'; }, /无效的跨页目标/],
    [p => { p.entry.transfer.state = 'missing'; }, /无效的跨页目标/],
    [p => { p.entry.transfer.carry[0].from.depth = 4; }, /超出入口层级/],
    [p => { p.entry.transfer.carry[0].key = 'date'; }, /字段重复/],
    [p => { p.entry.transfer.carry.shift(); }, /没有对应/],
    [p => { p.controls[0].transfer = transfer; }, /只有主入口/],
    [p => { p.entry.within = []; }, /within/],
    [p => { p.entry.within = { role: 'region' }; delete p.entry.transfer;
      p.controls = [{ ...p.entry, within: [p.entry.within] }]; }, /入口重复/],
  ]) assert.throws(() => plan(modify), expected);
});

test('Chromium follows a scoped action and rejects broken hierarchy, identity and transferred values', {
  skip: chromiumUnavailable, timeout: 30000,
}, async t => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { rows, entryCases } = plan();
  const ticket = (id, price) => '<div role="group" aria-label="Flight ' + id + '"><span role="status" aria-label="Flight">' + id +
    '</span><div role="group" aria-label="Economy"><span role="status" aria-label="Price">' + price +
    '</span><button data-af-state="expanded" data-af-feature="fares" onclick="location.href=\'/book/' + id + '\'">Book</button></div></div>';
  const source = '<main data-af-page="fares"><input aria-label="Departure" value="2027-03-04"><section aria-label="Results">' +
    ticket('AB123', '460') + ticket('CD456', '320') + '</section></main>';
  const result = '<main data-af-page="ticket"><div data-af-feature="ticket" data-af-state="selected">' +
    '<span role="status" aria-label="Selected flight">AB123</span><span role="status" aria-label="Date">2027-03-04</span>' +
    '<span role="status" aria-label="Total">460</span></div><span role="status" aria-label="Total">460</span></main>';
  let initial, destination;
  await page.route('http://127.0.0.1:23456/**', route => route.fulfill({ contentType: 'text/html',
    body: route.request().url().endsWith('/results') ? initial : destination }));
  const run = async (from = source, to = result, flight = 'AB123') => {
    initial = from;
    destination = to;
    await page.goto('http://127.0.0.1:23456/results');
    const marker = page.getByRole('group', { name: 'Flight AB123' }).first().getByRole('button').first();
    return observeFeature(rows, 'reserve', marker, entryCases, { flight });
  };
  const proof = await run();
  assert.equal(new URL(page.url()).pathname, '/book/AB123');
  assert.deepEqual(proof.entryIds, ['entry-fares', 'control-fares-1']);
  assert.doesNotMatch(JSON.stringify(proof), /AB123|460|2027/);
  const path = bookingPath();
  destination = result.replace('</main>', '<button>Pay</button></main>');
  await page.goto('http://127.0.0.1:23456/results');
  assert.equal(await replayJourney(page, path), 2);
  destination = destination.replace('>460<', '>320<');
  await page.goto('http://127.0.0.1:23456/results');
  await assert.rejects(replayJourney(page, path), /step 1.*changed field: price/);
  await assert.rejects(run(source, result, 'CD456'), /marker is not/);
  for (const [from, to, error] of [
    [source.replace('aria-label="Economy"', 'aria-label="Fare"'), result, /scope 3/],
    [source.replace('aria-label="Flight CD456"', 'aria-label="Flight AB123"'), result, /scope 2/],
    [source.replace('</button>', '</button><button>Book</button>'), result, /found 2/],
    [source.replace('>AB123<', '>CD456<'), result, /record mismatch/],
    [source, result.replace('>AB123<', '>CD456<'), /changed field: flight/],
    [source, result.replace('03-04', '03-05'), /changed field: date/],
    [source, result.replace('>460<', '>320<'), /changed field: price/],
    [source, result.replace('page="ticket"', 'page="other"'), /wrong destination page/],
  ]) await assert.rejects(run(from, to), error);
});
