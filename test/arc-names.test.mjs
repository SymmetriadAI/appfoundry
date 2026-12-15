import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import profile from '../benchmarks/arc/ctrip/names.json' with { type: 'json' };
import { revision } from '../lib/arc-benchmark/catalog.mjs';
import { historyLookup, resolveName } from '../lib/arc-benchmark/resolve-name.cjs';
import { pairCases, run } from '../lib/arc-benchmark/runner.mjs';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

test('reviewed aliases have one explicit role, scope and direction at the pinned revision', () => {
  assert.equal(profile.revision, revision);
  for (const key of ['id', 'name', 'alias']) {
    const values = profile.rules.map(rule => key === 'id' ? rule.id : [rule.scope, rule[key]].join('/'));
    assert.equal(new Set(values).size, values.length);
  }
  for (const rule of profile.rules) {
    assert(['link', 'combobox'].includes(rule.role));
    assert(rule.scope && rule.reason && rule.name && rule.alias && rule.name !== rule.alias);
    assert(!profile.rules.some(other => rule.alias === other.name));
  }
});

test('name diagnostics are unavailable to authoring and ordinary report readers', async () => {
  for (const args of [['convert', 'ctrip'], ['generate', 'ctrip'], ['audit']]) {
    assert.throws(() => execFileSync(process.execPath, ['bin/eval-arc.mjs', ...args, '--compat-names'],
      { stdio: 'pipe' }), error => error.status === 2 && /--compat-names only with ctrip --url/.test(error.stderr));
  }
  await assert.rejects(run('audit', undefined, { compatNames: true }), /Ctrip URL/);
  const entry = { title: 'Sort', requirement: 'REQ-1', id: 'sort' };
  const result = { status: 'failed', duration: 13, annotations: [{ type: 'appfoundry-name', description: 'flight-sort' }] };
  const spec = { title: entry.title, file: 'REQ-1.spec.ts', tests: [{ expectedStatus: 'passed', results: [result] }] };
  const report = { errors: [], suites: [{ specs: [spec] }] };
  assert.throws(() => pairCases([entry], report), /Unexpected name alias/);
  const [row] = pairCases([entry], report, false, profile);
  assert.deepEqual(row.aliases, ['flight-sort']);
  assert.equal(row.status, 'failed');
  result.annotations.push({ type: 'appfoundry-lookup', description: profile.history.id });
  const [withLookup] = pairCases([entry], report, false, profile);
  assert.deepEqual(withLookup.nameLookups, ['history-with-departure']);
  assert.deepEqual(withLookup.aliases, ['flight-sort']);
  result.annotations[1].description = 'unreviewed';
  assert.throws(() => pairCases([entry], report, false, profile), /Unexpected name lookup/);
  result.annotations.pop();
  result.annotations[0].description = 'unreviewed';
  assert.throws(() => pairCases([entry], report, false, profile), /Unexpected name alias/);
});

test('aliases preserve exact control identity, visibility, scope and strict selection in Chromium',
  { skip: chromiumUnavailable, timeout: 20000 }, async t => {
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(1000);
    const info = { annotations: [] };
    const area = html => '<section aria-label="Flight results">' + html + '</section>';
    const menu = name => '<select aria-label="' + name + '"><option>Sample</option></select>';
    const alias = menu('Sort flights');
    const primary = menu('Sort by');
    const lookup = name => page.getByLabel(name, { exact: true });
    const resolve = (name = 'Sort by') => resolveName(profile.rules, info, {
      scope: 'Flight results', container: page.getByRole('region', { name: 'Flight results', exact: true }),
      name, lookup, original: lookup(name),
    });
    await page.setContent(area(primary + alias));
    assert.equal(await resolve(), 'Sort by');
    assert.equal(await resolve('Sort'), 'Sort');
    for (const html of [area(alias + alias), area(alias) + area('Second results'), area(alias) + alias,
      area('<input aria-label="Sort flights">'), area('') + alias, area('<div hidden>' + alias + '</div>'),
      area(menu('Sort flights by price'))]) {
      await page.setContent(html);
      await assert.rejects(resolve(), /strict mode|Ambiguous|Timeout/, html);
    }
    assert.deepEqual(info.annotations, []);
    await page.setContent(area(alias));
    const before = await page.content();
    assert.equal(await resolve(), 'Sort flights');
    assert.equal(await page.content(), before);
    assert.deepEqual(info.annotations, [{ type: 'appfoundry-name', description: 'flight-sort' }]);

    await page.setContent('<section aria-label="Popular airports"><a href="/pek">Beijing Capital Airport PEK</a></section>');
    const container = page.getByRole('region', { name: 'Popular airports', exact: true });
    const link = name => container.getByRole('link', { name, exact: true });
    const name = 'Beijing Capital Airport';
    const resolved = await resolveName(profile.rules, info, {
      scope: 'Popular airports', container, name, original: link(name), lookup: link,
    });
    assert.equal(await link(resolved).getAttribute('href'), '/pek');
    assert.equal(info.annotations.at(-1).description, 'capital-pek');
  });

test('a dated history lookup stays scoped to the selected day and preserves strict positive and negative locators',
  { skip: chromiumUnavailable, timeout: 25000 }, async t => {
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const info = { annotations: [] };
    const role = kind => (scope, name) => scope.getByRole(kind, { name, exact: true });
    const lookup = historyLookup(profile.history, role('button'), role('region'), () => info);
    const name = 'Route (A+B)';
    const date = '2028-02-29', day = 'February 29, 2028';
    const stamp = '<time datetime="' + date + '">' + day + '</time>';
    const row = '<li><button><strong>' + name + '</strong> ' + stamp + '</button></li>';
    const area = (content, title = 'Search history') =>
      '<section aria-label="' + title + '"><ul>' + content + '</ul></section>';
    const action = (p = page, title = 'Search history') => lookup.action(lookup.region(p, title), name);
    await page.setContent(area(row));
    assert.equal(await action().count(), 0);
    assert.throws(() => lookup.remember(page, '2027-02-29'), /Invalid selected/);
    lookup.remember(page, date);
    lookup.remember(page, date);
    assert.equal(await lookup.action(role('region')(page, 'Search history'), name).count(), 0);
    assert.deepEqual(info.annotations, []);
    const locator = action();
    assert.equal(await locator.count(), 1);
    assert.deepEqual(info.annotations, [{ type: 'appfoundry-lookup', description: profile.history.id }]);
    await locator.click({ timeout: 1500 });
    const primary = '<li><button>' + name + '</button></li>';
    await page.setContent(area(row + primary));
    assert.equal(await locator.count(), 1);
    assert.equal(await locator.innerText(), name);
    // With a hidden date the accessible name is already the upstream
    // name, so preserve the native lookup.
    await page.setContent(area(row.replace('<time', '<time hidden')));
    assert.equal(await locator.and(role('button')(page, name)).count(), 1);
    await page.setContent(area(row + row));
    assert.equal(await locator.count(), 2);
    await assert.rejects(locator.click({ timeout: 1000 }), /strict mode/);
    for (const content of [
      area(row.replace('</strong> ', '</strong>')), area(row) + area(''), area(row, 'Other'), area(row.replace('li>', 'div>').replace('/li>', '/div>')),
      area(row.replace('2028-02-29', '2028-02-28')), area(row.replace(day, 'February 28, 2028')),
      area(row.replace(stamp, day)),
      area(row.replace('<button>', '<button aria-label="' + name + ' ' + day + '">').replace('<time', '<time hidden')),
      area(row.replace('</button>', '<time hidden></time></button>')),
      area(row.replaceAll('button', 'a').replace('<a>', '<a href="/">')),
      area(row.replace(name, 'Route AB')), area(row.replace('<li>', '<li hidden>')),
      area(row.replace('<button>', '<button aria-label="' + name + ' ' + day + '">').replace('<strong>', '<strong>Bad')),
    ]) {
      await page.setContent(content);
      assert.equal(await locator.count(), 0, content);
    }
    await page.setContent(area(row));
    assert.equal(await action().count(), 1);
    await page.locator('li').evaluate(el => el.remove());
    assert.equal(await locator.count(), 0);
    const another = await browser.newPage();
    await another.setContent(area(row));
    assert.equal(await action(another).count(), 0);
    lookup.remember(page, '2028-03-01');
    await page.setContent(area(row));
    assert.equal(await action().count(), 0);
  });
