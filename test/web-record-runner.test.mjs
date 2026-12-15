import assert from 'node:assert/strict';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { replayJourney } from '../lib/web-journey-runner.mjs';
import { journeyStop } from '../lib/scenario-runner.mjs';

const container = { id: 'saved', role: 'region', name: 'Saved', route: '/' };
const step = (action, extra, target = container) => ({ action, target, ...extra });
const item = id => ({ id, role: 'button', name: [{ capture: 'title' }, ' ', { capture: id, format: 'iso' }] });
const both = step('records', { items: ['late', 'early'].map(item), match: 'ordered' });
const empty = step('records', { items: [], match: 'exact', empty: 'Nothing saved' });
const day = id => id === 'early' ? '2027-04-05' : '2027-04-06';
const capture = (as, name) => step('capture', { as, read: name ? 'date' : 'value' },
  { id: as, role: name ? 'group' : 'textbox', name: name ?? 'Title', route: '/' });
const prefix = [capture('title'), capture('early', 'Start'), capture('late', 'End')];
const time = id => '<time datetime="' + day(id) + '">' + day(id) + '</time>';
const row = id => '<li><button onclick="document.title=this.innerText">North ' + time(id) + '</button>' +
  '<button onclick="this.parentElement.remove()">Delete</button></li>';
const list = row('late') + row('early');
const html = (rows = list, after = '') => '<!doctype html><title>Saved</title>' +
  '<input aria-label="Title" value="North"><div role="group" aria-label="Start">' + time('early') + '</div>' +
  '<div role="group" aria-label="End">' + time('late') + '</div>' +
  '<ul>' + list + '</ul><section aria-label="Saved"><ul>' + rows + '</ul>' + after + '</section>';

async function fixture(t) {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const play = (...steps) => replayJourney(page, { id: 'collection', steps, locale: 'en' });
  async function rejected(steps, step, reason) {
    await assert.rejects(play(...steps), error => {
      assert.deepEqual(journeyStop({ steps }, error), { step, reason }, error.message);
      assert.doesNotMatch(error.message, /North|2027|localhost|private|script/);
      return true;
    });
  }
  return { page, play, rejected };
}

const settings = { skip: chromiumUnavailable, timeout: 35000 };
test('choose and remove by compound identity inside one named collection, never by position', settings, async t => {
  const { page, play, rejected } = await fixture(t);
  await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: html() }));
  await page.goto('http://localhost/?private');
  const fresh = { id: 'detail', role: 'heading', name: 'Details' };
  const open = step('openRecord', { record: 'early', fresh });
  await play(...prefix, both, open);
  assert.equal(await page.title(), 'North 2027-04-05');
  const keep = step('records', { items: [item('late')], match: 'exact' });
  await play(...prefix, both, step('removeRecord', { record: 'early', button: 'Delete' }), keep);
  assert.equal(await page.getByRole('listitem').count(), 3);
  // A DOM-only delete must fail when the server still returns both rows.
  await rejected([...prefix, keep, step('reload'), { ...keep, restoredFrom: 4 }], 6, 'record-set');
  await play(...prefix, both, step('reload'), { ...both, restoredFrom: 4 });
  await page.setContent(html(list, '<h2>Details</h2>'));
  await rejected([...prefix, both, open], 5, 'unexpected-visible');
  await page.setContent(html(list, '<h2 aria-hidden="true">Details</h2>'));
  await rejected([...prefix, both, open], 5, 'unexpected-visible');
});

test('distinguish membership, order, collisions and deceptive labels', settings, async t => {
  const { page, play, rejected } = await fixture(t);
  await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: html() }));
  await page.goto('http://localhost/');
  const check = async (rows, code, snapshot = both) => {
    await page.setContent(html(rows));
    await rejected([...prefix, snapshot], 4, code);
  };
  await play(...prefix, { ...both, differBy: ['late', 'early'] });
  await rejected([...prefix, { ...both, differBy: ['title', 'title'] }], 4, 'record-difference');
  await check(row('early') + row('late'), 'record-order');
  await play(...prefix, { ...both, match: 'exact' });
  const extra = '<li><button>Another record</button></li>';
  await check(list + extra, 'record-set');
  await play(...prefix, { ...both, match: 'contains' });
  await check(list + '<li aria-hidden="true">Another record</li>', 'record-set');
  await check(list + row('early'), 'ambiguous', { ...both, match: 'contains' });
  await check(list + row('early').replace('<li>', '<li aria-hidden="true">'), 'ambiguous', { ...both, match: 'contains' });
  await check(list.replace('</li><li>', ''), 'ambiguous', { ...both, match: 'contains' });
  await check(list, 'ambiguous', { ...both, items: [item('early'), item('early')] });
  await check(list.replace('datetime="2027-04-06"', 'datetime="2027-04-05"'), 'mismatch');
  await check(list.replace('<button onclick', '<button disabled onclick'), 'disabled');
  await check(list.replace('>North', ' aria-label="North 2027-04-06">South'), 'mismatch');
  await check(list.replace('North ', 'Northwest '), 'not-found');
});

test('require a positive empty state and reject a redirected or unsuccessful refresh', settings, async t => {
  const { page, play, rejected } = await fixture(t);
  const message = '<p>Nothing saved</p>';
  let status = 200, body = html('', message);
  await page.route('http://localhost/**', route => route.fulfill({ status, contentType: 'text/html', body }));
  await page.goto('http://localhost/?private');
  const steps = [empty, step('reload'), { ...empty, restoredFrom: 1 }];
  await play(...steps);
  await page.setContent(html('<li aria-hidden="true">Leaked</li>', message));
  await rejected([empty], 1, 'unexpected-visible');
  await page.setContent(html('', message + '<a href="/leak">Leaked</a>'));
  await rejected([empty], 1, 'unexpected-visible');
  await page.setContent(html('', '<p>Cleared</p>'));
  await rejected([empty], 1, 'empty-message');
  await page.setContent(html('', message + message));
  await rejected([empty], 1, 'ambiguous');
  await page.setContent(html('', message));
  body += '<script>history.replaceState(null, "", "/?wrong")</script>';
  await rejected(steps, 2, 'reload-failed');
  status = 503;
  body = html('', message);
  await rejected(steps, 2, 'reload-failed');
});

test('exact result size includes extras and rejects inaccessible visible records', settings, async t => {
  const { page, play, rejected } = await fixture(t);
  await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: html() }));
  await page.goto('http://localhost/');
  const total = step('assert', { read: 'itemCount', expect: { fact: 'size' }, expected: 2 });
  await play(total);
  await page.setContent(html(list + '<li>Other</li>'));
  await rejected([total], 1, 'mismatch');
  await page.setContent(html(list + '<li aria-hidden="true">Other</li>'));
  await rejected([total], 1, 'unreadable');
  await page.setContent(html(list.replace('<li>', '<li style="opacity:0">')));
  await rejected([total], 1, 'unreadable');
});

test('a short history label never weakens the restored picker value', settings, async t => {
  const { page, play, rejected } = await fixture(t);
  await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: html() }));
  await page.goto('http://localhost/');
  const short = item('early');
  short.name[0].label = 'North';
  const snapshot = step('records', { items: [short], match: 'contains' });
  const target = { role: 'textbox', name: 'Restored', route: '/', id: 'field' };
  const open = step('openRecord', { record: 'early', fresh: target });
  const result = step('assert', { read: 'value', expect: { sameAs: 'title' } }, target);
  const run = [...prefix, snapshot, open, result];
  const render = (from, to) => page.setContent(html().replace('value="North"', 'value="' + from + '"')
    .replaceAll('document.title=this.innerText', 'document.getElementById(\'output\').hidden=false') +
    '<input id="output" hidden aria-label="Restored" value="' + to + '">');
  await render('North (N01)', 'North (N01)');
  await play(...run);
  await render('North (N01)', 'North (N02)');
  await rejected(run, 6, 'mismatch');
  for (const from of ['North', 'Northwest (N01)', 'North (N01) extra', 'North (other text)']) {
    await render(from, from);
    await rejected(run, 4, 'mismatch');
  }
});

test('a confirmed removal can settle asynchronously without excusing a pre-existing result', settings, async t => {
  const { page, play, rejected } = await fixture(t);
  const trigger = { id: 'delete', role: 'button', name: 'Delete', key: 'delete', route: '/' };
  const check = step('observe', {}, { ...container, absent: [trigger] });
  await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body:
    '<section aria-label="Saved"><button onclick="setTimeout(() => this.remove(), 150)">Delete</button></section>' }));
  await page.goto('http://localhost/');
  await rejected([check], 1, 'unexpected-visible');
  await play(step('click', {}, trigger), check);
  assert.equal(await page.getByRole('button').count(), 0);
});
