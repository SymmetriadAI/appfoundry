import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { measureReadability } from '../lib/prototype-readability.mjs';
import { capturePrototypes, prototypeLocales } from '../lib/stage-prototype.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

const chromium = { skip: chromiumUnavailable };

async function render(t, html) {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.setContent('<style>body{font:16px system-ui;margin:16px;background:white;color:black}</style><h1>Journal</h1>' + html);
  return (viewport = 'narrow', protocolVersion = 34) => measureReadability(page, { fullPage: true }, { viewport, protocolVersion });
}

test('the lower quartile detects an unreadable edge and final line without flattening a decorative stripe', chromium, async t => {
  const inspect = await render(t, `<style>
    span{font:18px/24px monospace;display:inline-block;white-space:pre}
    .edge{background:linear-gradient(to right,black 40%,white 40%)}
    .line{background:linear-gradient(white 50%,black 50%)}
    .stripe{background:linear-gradient(to right,white 48%,black 48%,black 52%,white 52%)}
  </style>
  <p><span class="edge">Track the page</span></p>
  <p><span class="line">Review the entry
Record a thought</span></p>
  <p><span class="stripe">Journal margin</span></p>`);
  const current = await inspect();
  const failures = current.findings.filter(f => f.code === 'text-contrast');
  assert.deepEqual(failures.map(f => f.text), ['Track the page', 'Review the entry Record a thought']);
  assert.equal(current.findings.find(f => f.code === 'local-contrast' && f.text === 'Journal margin')?.severity, 'warning');
  const prior = await inspect('narrow', 33);
  assert.deepEqual(prior.findings.filter(f => f.code === 'text-contrast').map(f => f.text), ['Journal margin']);
});

test('touch and container advisories respect larger labels and intentional scroll regions', chromium, async t => {
  const inspect = await render(t, `<style>
    label{display:flex;align-items:center;height:48px}button{width:80px;height:44px}
    section{width:120px;overflow-x:hidden}section div{width:180px}button.small{width:32px;height:32px}
  </style>
  <button class="small">+</button><label><input type="checkbox">Archive</label>
  <section><div><button>Inspect</button></div></section>
  <section style="overflow-x:auto"><div><button>Browse</button></div></section>`);
  const { findings, errors } = await inspect();
  assert.equal(errors, 0);
  assert.deepEqual(findings.filter(f => f.code === 'touch-target').map(f => f.text), ['+']);
  assert.deepEqual(findings.filter(f => f.code === 'container-overflow').map(f => f.text), ['Inspect']);
  assert.ok(!(await inspect('desktop')).findings.some(f => f.code === 'touch-target'));
});

test('all changed Web pages have both languages even on an imported incremental project', () => {
  const pages = ['today', 'history'].map(id => ({ platform: 'web', id, surface: 'product' }));
  const run = { platforms: ['web'], mode: 'incremental', protocolVersion: 34 };
  assert.deepEqual(prototypeLocales(pages, run), ['today', 'history']);
  assert.deepEqual(prototypeLocales(pages, { ...run, protocolVersion: 33 }), ['today']);
});

test('native previews publish real pixel diagnostics without requiring a Web heading or token sheet', chromium, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-native-audit-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const dir = join(cwd, '.appfoundry/prototype');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'today.html'), '<!doctype html><meta name="viewport" content="width=device-width"><body>' +
    '<strong>Today</strong><p style="color:white;background:white">Drink water</p><button style="height:28px">Done</button></body>');
  const catalog = { pages: [{ id: 'today', title: 'Journal', platform: 'mobile' }] };
  const run = { id: 'native', protocolVersion: 34, mode: 'new', platforms: ['mobile'] };
  const capture = await capturePrototypes({ cwd, catalog, run });
  const { diagnostics } = JSON.parse(await readFile(join(dir, 'readability.json')));
  assert.deepEqual(diagnostics, JSON.parse(JSON.stringify(capture.diagnostics)));
  assert.equal(diagnostics[0].viewport, 'native');
  assert.deepEqual(diagnostics[0].findings.filter(f => f.severity === 'error').map(f => f.code), ['text-contrast']);
  assert.ok(diagnostics[0].findings.some(f => f.code === 'touch-target'));
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'images.json'))).supportFiles, ['.appfoundry/prototype/readability.json']);
  assert.ok(capture.artifacts.some(file => file.path.endsWith('readability.json')));
  const mixed = await capturePrototypes({ cwd, catalog: { ...catalog, changedPageIds: ['today'] },
    run: { ...run, mode: 'incremental', platforms: ['mobile', 'web'] } });
  assert.equal(mixed.diagnostics[0].viewport, 'native');
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'images.json'))).supportFiles, ['.appfoundry/prototype/readability.json']);
});
