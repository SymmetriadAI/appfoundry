import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { assertVisualMeasurements, visualCheck, visualResults } from '../lib/visual-repair.mjs';
import { inspectRepairs } from '../lib/visual-repair-runner.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

test('only measured bilingual coverage of the specific surface can authorize a repair', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-repair-proof-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const folder = join(cwd, 'test-results/appfoundry');
  await mkdir(folder, { recursive: true });
  const pages = [{ id: 'orders' }, { id: 'home', visualRepair: { tablet: true } }];
  assert.equal(visualCheck(pages.slice(0, 1)), undefined);
  const { coverage } = visualCheck(pages);
  assert.equal(coverage.views.length, 6);
  const { token } = coverage;
  const submit = async value => {
    await writeFile(join(folder, 'visual-' + token + '.json'), JSON.stringify(value));
    return visualResults(cwd, coverage);
  };
  const passed = { errors: 0, warnings: 0 };
  const views = coverage.views.map(view => ({ ...view, readability: { ...passed, samples: 20 },
    normal: { ...passed, reducedMotion: false }, reduced: { ...passed, reducedMotion: true } }));
  await assert.rejects(submit({ views, token: 'old' }), /stale/);
  await assert.rejects(submit({ views: views.slice(1), token }), /Missing/);
  await assert.rejects(submit({ views: views.toReversed(), token }), /Invalid/);
  const repairs = await submit({ token, views });
  const evidence = [{ kind: 'visual-repair', passed: true, repairs }];
  assertVisualMeasurements(pages, evidence);
  assert.throws(() => assertVisualMeasurements(pages, []), /Missing/);
  assert.throws(() => assertVisualMeasurements(pages, [...evidence, ...evidence]), /extra/);
  assert.throws(() => assertVisualMeasurements(pages, [{ ...evidence[0], repairs: repairs.slice(0, 4) }]), /Incomplete/);
  for (const field of ['normal', 'reduced', 'readability']) {
    const failed = structuredClone(views);
    Object.assign(failed.at(-1)[field], { errors: 1, firstError: field });
    await assert.rejects(submit({ token, views: failed }), new RegExp('home / en / tablet / ' + field));
  }
});

test('the shipping probe detects illegible type and reduced-motion leaks in fresh contexts',
  { skip: chromiumUnavailable }, async t => {
    const browser = await launchChromium();
    t.after(() => browser.close());
    const observed = [];
    const adapter = { openVisual: async options => {
      const { locale, viewport, reducedMotion } = options;
      const context = await browser.newContext({ viewport, locale, reducedMotion });
      const page = await context.newPage();
      await page.route('http://localhost/orders', route => route.fulfill({ contentType: 'text/html', body: `
        <html lang="${locale}"><style>body{background:white;color:black}
        p{color:#fcfcfc} @keyframes pulse{from{transform:scale(.98)}to{transform:scale(1)}}
        h1{animation:pulse 1s infinite alternate}</style>
        <main data-af-page="orders"><h1>Orders</h1><p>Urgent delivery</p></main></html>` }));
      await page.goto('http://localhost/orders');
      observed.push(options);
      return { page, close: () => context.close() };
    } };
    const pages = [{ id: 'orders', surface: 'product', route: '/orders' }];
    const results = await inspectRepairs(adapter, pages);
    assert.equal(observed.length, 8);
    assert.equal(browser.contexts().length, 0);
    assert.equal(results.length, 4);
    assert.ok(results.every(r => r.readability.firstError.includes('text-contrast')));
    assert.ok(results.every(r => r.reduced.firstError.includes('reduced-motion-active-animation')));
    await assert.rejects(inspectRepairs(adapter, [{ ...pages[0], route: '/unknown' }]), /Wrong repair route/);
    assert.equal(browser.contexts().length, 0);
  });
