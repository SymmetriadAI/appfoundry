import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setConceptMode } from '../test-support/landing-concepts.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { authorReactSources, canSplitPrototype } from '../lib/parallel-react.mjs';
import { bundlePage, openPreview } from '../lib/react-prototype.mjs';
import { launchChromium } from '../lib/browser-host.mjs';
import { conceptIndex, publishConcepts } from '../lib/landing-concepts.mjs';
import {
  brandLogoPath, brandLogoReference, publishBrandLogo, readGeneratedVisuals, visualAssetPath, visualAssetReference,
} from '../lib/stage-brand-logo.mjs';
import { paths } from '../lib/stage-files.mjs';
import { MAX_ARTIFACT_BYTES } from '../lib/store.mjs';
import { planPaths, sealStagePlan, verifyFreeze } from '../lib/stage-plan.mjs';
import { capturePrototypes, embedPrototypeAssets } from '../lib/stage-prototype.mjs';
import { measureReadability } from '../lib/prototype-readability.mjs';
import { authorWithArtwork, imageConcurrency, parallelJobs, plannedArtwork } from '../lib/prototype-work.mjs';
import { executeStage } from '../lib/stages.mjs';

const draftPage = { id: 'timer', platform: 'web', surface: 'product', prototypeModel: '{seconds: number}' };
const draftInputs = { localInputs: { sources: { [paths.product]: 'Brew timer', [paths.design]: 'Paper texture' } },
  pagesToPrototype: [draftPage], parallelArtwork: [{ reference: '/brand/logo.png' }] };

test('parallel React requires a complete new product plan and falls back on old runs, feedback or dependent art', t => {
  const previous = process.env.APPFOUNDRY_IMAGE_CONCURRENCY;
  t.after(() => {
    if (previous === undefined) delete process.env.APPFOUNDRY_IMAGE_CONCURRENCY;
    else process.env.APPFOUNDRY_IMAGE_CONCURRENCY = previous;
  });
  process.env.APPFOUNDRY_IMAGE_CONCURRENCY = '4';
  const run = { mode: 'new', platforms: ['web'], protocolVersion: 11 };
  const split = (change = {}, inputs = {}, catalog = {}) =>
    canSplitPrototype({ ...run, ...change }, catalog, { ...draftInputs, ...inputs });
  assert.ok(split());
  for (const change of [{ mode: 'incremental' }, { protocolVersion: 10 },
    { platforms: ['web', 'mobile'] }, { prototypeReview: { feedback: 'Update logo' } }]) assert.ok(!split(change));
  for (const change of [{ surface: 'landing' }, { prototypeModel: {} }, { prototypeModel: 'a'.repeat(1801) },
    { id: '../unsafe' }]) assert.ok(!split({}, { pagesToPrototype: [{ ...draftPage, ...change }] }));
  assert.ok(!split({}, { localInputs: undefined }));
  assert.ok(!split({}, { prototypeDraft: { feedback: 'Repair the existing view' } }));
  assert.ok(!split({}, { parallelArtwork: [] }));
  const empty = { prototypeArt: { logo: null, visuals: [] } };
  assert.ok(split({}, { parallelArtwork: [] }, empty));
  assert.ok(split({ protocolVersion: 19 }, { parallelArtwork: [] }, empty));
  process.env.APPFOUNDRY_IMAGE_CONCURRENCY = '1';
  assert.ok(!split());
});

test('view and state run concurrently with isolated inputs and assemble approved, independently bundled modules', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-split-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const started = [];
  const inputs = { ...draftInputs, pagesToPrototype: [draftPage, { ...draftPage, id: 'clock' }],
    prototypeImageOrder: ['Tea study'], webJourneys: 'Keep timer after navigation',
    uiSkillReferences: [{ skill: 'web-design-guidelines' }], optionalReferences: { methods: ['Bleed the illustration'] } };
  const result = await authorReactSources(cwd, inputs, ['study.webp'], async (pass, opts) => {
    started.push(pass);
    await Promise.resolve();
    assert.equal(started.length, 2);
    assert.equal(opts.sandbox, 'read-only');
    assert.match(opts.prompt, /Brew timer/);
    assert.match(opts.prompt, /seconds: number/);
    assert.match(opts.prompt, /hook receives empty props/);
    assert.match(opts.prompt, /Keep timer after navigation/);
    assert.match(opts.prompt, /must never fall back to preview data/);
    assert.ok(opts.signal instanceof AbortSignal);
    if (pass === 'interaction') {
      assert.deepEqual(opts.images, []);
      assert.doesNotMatch(opts.prompt, /Paper texture|Tea study|Bleed the illustration|web-design-guidelines/);
      return opts.parseResponse({ body0: 'return {seconds: 30}', body1: 'return {seconds: 60}' });
    }
    assert.equal(pass, 'generation');
    assert.deepEqual(opts.images, ['study.webp']);
    assert.match(opts.prompt, /Paper texture/);
    assert.match(opts.prompt, /"attachmentOrder":\["Tea study"\]/);
    assert.match(opts.prompt, /Bleed the illustration/);
    assert.match(opts.prompt, /web-design-guidelines/);
    assert.match(opts.prompt, /@tailwind utilities;/);
    assert.throws(() => opts.parseResponse({ jsx0: 'a', jsx1: 'b', css: ' ', summary: 'test' }));
    const jsx = 'export default function Page({locale, ...props}) {return <p>{useProduct(locale, props).seconds}</p>}';
    return opts.parseResponse({ jsx0: jsx, jsx1: jsx, css: 'p{color:navy}', summary: 'timer' });
  });
  assert.equal(result.summary, 'timer');
  for (const [id, seconds] of [['timer', 30], ['clock', 60]]) {
    const source = await readFile(join(cwd, paths.prototype, id + '.jsx'), 'utf8');
    assert.match(source, new RegExp('seconds: ' + seconds));
    await bundlePage(source, id);
  }
  assert.equal(await readFile(join(cwd, paths.prototype, '_styles.css'), 'utf8'), 'p{color:navy}');
});

test('an invalid hook cancels the view and leaves no partial React page', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-split-abort-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let drained = false;
  await assert.rejects(authorReactSources(cwd, draftInputs, [], async (pass, options) => {
    if (pass === 'interaction') return options.parseResponse({ body0: '' });
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
    drained = true;
  }), /Invalid React source field/);
  assert.ok(drained);
  await assert.rejects(readFile(join(cwd, paths.prototype, 'timer.jsx')), { code: 'ENOENT' });
});

test('shared language and media controls keep the split hook mounted when an image fails', {
  skip: chromiumUnavailable,
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-split-media-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const model = async (pass, opts) => opts.parseResponse(pass === 'interaction'
    ? { body0: 'const [n, set] = React.useState(1); return {n, step: () => set(v => v+1)};' }
    : { jsx0: `export default function Page({locale,setLocale,...props}) {
      const {n,step} = useProduct(locale,props);
      return <main><LocaleSwitch className="lang" locale={locale} setLocale={setLocale}/>
        <button onClick={step}>{n}</button>
        <Art src="/brand/logo.png" alt={locale === 'en' ? 'Timer' : '计时器'}/>
      </main>
    }`, css: 'main { color: black }', summary: 'timer' });
  await authorReactSources(cwd, draftInputs, [], model);
  const source = await readFile(join(cwd, paths.prototype, 'timer.jsx'), 'utf8');
  await assert.rejects(authorReactSources(cwd, draftInputs, [], model), { code: 'EEXIST' });
  const browser = await launchChromium();
  t.after(() => browser.close());
  const { page, load, check } = await openPreview(browser, {
    viewport: { width: 390, height: 844 }, locale: 'zh', css: '', assets: new Map(),
    bundle: await bundlePage(source, 'timer'),
  });
  await load();
  await page.getByText('计时器').waitFor();
  await page.getByRole('button', { name: '1' }).click();
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByText('Timer').waitFor();
  assert.equal(await page.locator('[data-locale-switcher] [aria-pressed=true]').textContent(), 'English');
  assert.ok(await page.getByRole('button', { name: '2' }).isVisible());
  check();
});

test('React previews reject imports outside the pinned browser libraries', async () => {
  for (const code of ['import "node:fs"', 'import "./page.jsx"', 'import("react")', 'require("os")',
    'import "@radix-ui/react-dialog/dist/index.js"', 'import("@radix-ui/react-select")', 'import "react-dom"']) {
    await assert.rejects(bundlePage(code + '; export default () => <main/>', 'landing'), /unsupported preview import/);
  }
});

test('pinned dialogs, popovers and selects work offline with keyboard focus and dismissal',
  { skip: chromiumUnavailable }, async t => {
    const browser = await launchChromium();
    t.after(() => browser.close());
    const bundle = await bundlePage(`
      import * as Dialog from '@radix-ui/react-dialog';
      import * as Popover from '@radix-ui/react-popover';
      import * as Select from '@radix-ui/react-select';
      export default function Page() {
        return <main>
          <Dialog.Root><Dialog.Trigger>Approve</Dialog.Trigger><Dialog.Portal><Dialog.Content>
            <Dialog.Title>Confirm release</Dialog.Title><Dialog.Description>Check the version</Dialog.Description>
            <Dialog.Close>Return</Dialog.Close>
          </Dialog.Content></Dialog.Portal></Dialog.Root>
          <Popover.Root><Popover.Trigger>Details</Popover.Trigger><Popover.Portal>
            <Popover.Content aria-label="Release notes">Version 17</Popover.Content>
          </Popover.Portal></Popover.Root>
          <Select.Root defaultValue="today"><Select.Trigger aria-label="Window"><Select.Value /></Select.Trigger>
            <Select.Portal><Select.Content><Select.Viewport>
              <Select.Item value="today"><Select.ItemText>Today</Select.ItemText></Select.Item>
              <Select.Item value="tomorrow"><Select.ItemText>Tomorrow</Select.ItemText></Select.Item>
            </Select.Viewport></Select.Content></Select.Portal>
          </Select.Root>
        </main>
      }`, 'approval');
    const { page, load, check } = await openPreview(browser, { bundle, css: '', assets: new Map(),
      viewport: { width: 390, height: 844 }, locale: 'en' });
    await load();
    page.setDefaultTimeout(4000);
    for (const [trigger, title] of [['Approve', 'Confirm release'], ['Details', 'Release notes']]) {
      const button = page.getByRole('button', { name: trigger });
      await button.press('Enter');
      const dialog = page.getByRole('dialog', { name: title });
      await dialog.waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('button:focus').filter({ hasText: trigger }).waitFor();
    }
    const menu = page.getByRole('combobox', { name: 'Window' });
    await menu.press('Enter');
    await page.getByRole('option', { name: 'Today' }).waitFor();
    await page.keyboard.press('ArrowDown');
    await page.locator('[role=option]:focus').filter({ hasText: 'Tomorrow' }).waitFor();
    await page.keyboard.press('Enter');
    await page.getByRole('listbox').waitFor({ state: 'hidden' });
    assert.equal(await menu.textContent(), 'Tomorrow');
    check();
  });

test('offline React preview preserves state across languages, blocks network and surfaces render errors', {
  skip: chromiumUnavailable,
}, async t => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const bundle = await bundlePage(`
    import {useState} from "react";
    export default function Page({locale, setLocale}) {
      const [count, change] = useState(1);
      return <main><button onClick={()=>change(count+1)}>{count}</button>
        <button onClick={()=>setLocale("en")}>{locale}</button></main>;
    }`, 'tickets');
  const options = { viewport: { width: 390, height: 844 }, locale: 'zh', assets: new Map(), css: 'body{margin:0}' };
  const { page, load, check } = await openPreview(browser, { ...options, bundle });
  await load();
  await page.getByRole('button', { name: '1' }).click();
  await page.getByRole('button', { name: 'zh-CN' }).click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await page.getByRole('button').first().textContent(), '2');
  assert.equal(await page.evaluate(() => fetch('https://outside.invalid').then(() => true, () => false)), false);
  check();
  const broken = await openPreview(browser, { ...options, bundle: await bundlePage(
    'export default function Page(){ throw Error("bad render") }', 'broken') });
  await assert.rejects(broken.load(), /bad render/);
});

const unavailable = process.platform === 'win32' ? 'Executable fixture requires POSIX.'
  : chromiumUnavailable;

const transparentPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAV0lEQVR4nO3QQQ0AMAgEQbzUFXIwTjXwIk1nkhNwGwEAAAAwdCp7c9v/BRBAAAEEEEAAAQQQQAABBBBAAAEEEEAAAQQQQAABBBBAAAEEEOCHAAAAAMBzLmjH+GrRUYXRAAAAAElFTkSuQmCC',
  'base64',
);
const opaquePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAo0lEQVR4nO3QwQmAQBAEwc3lsjIcEz+DkKNA+1HfYeiZmf1z/IDGD2j8gMYPaPyAxg9o/IDGD2j8gMYPaPyAxg9o/IDGD2j8gPZuYN0XVYACFKAABShAAQpQgAIUoAAFKEABClCAAhSgAAUoQAEKUIACFKAABShAAc4H+AB+QOMHNH5A4wc0fkDjBzR+QOMHNH5A4wc0fkDjBzR+QOMHNH6AegB69O0eyNtj5wAAAABJRU5ErkJggg==',
  'base64',
);

const tokens = {
  version: 1,
  meta: { styleId: 'soft-industrial', motionStyleId: 'staggered-motion', theme: 'light', density: 'comfortable' },
  color: {
    background: '#EAECE7', surface: '#F5F6F2', surfaceSubtle: '#DFE3DC', text: '#1B2321', textMuted: '#475550',
    border: '#C9CFC6', borderControl: '#687670', accent: '#A8411E', onAccent: '#FFFFFF', focus: '#1F5799',
    successText: '#185E45', successBg: '#E6F2EC', warningText: '#7C4D08', warningBg: '#FBF1DC',
    dangerText: '#9E282F', dangerBg: '#FCEAEA',
  },
  typography: {
    family: 'system-ui, sans-serif',
    sizes: { caption: 13, body: 16, section: 30, heading: 48 },
    lineHeights: { caption: 1.45, body: 1.65, section: 1.25, heading: 1.15 },
    measure: '62ch',
    locales: { zh: { bodyLineHeight: 1.7 }, en: { bodyLineHeight: 1.6 } },
  },
  spacing: { sm: 8, md: 16, lg: 32 },
  motion: {
    duration: { fast: 100, normal: 180, panel: 240 },
    easing: { standard: 'ease', enter: 'ease-out', exit: 'ease-in' },
    reducedMotion: 'static',
    patterns: ['hero-choreography', 'interactive-showcase', 'scroll-depth', 'surface-highlight'],
  },
};

test('boxless responsive wrappers do not clip text, real outer overflow still counts', { skip: unavailable }, async t => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.setContent(`<h1>Movies</h1><main><section style="display:contents;overflow:hidden">
    <p style="white-space:nowrap">Letters from the Tangerine Sea</p></section></main>`);
  const clipping = async () => (await measureReadability(page, { fullPage: true }, { viewport: 'narrow' }))
    .findings.filter(row => row.code === 'clipped-text');
  assert.deepEqual(await clipping(), []);
  await page.locator('main').evaluate(el => { el.style.cssText = 'width:50px;overflow:hidden'; });
  const issues = await clipping();
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'error');
});

test('text contrast measures actual text, never a radio dot or checkbox value', { skip: unavailable }, async t => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.setContent(`<style>
    body{font:16px system-ui;color:#081e29;background:#ffe0ab}
    input{font:inherit;color:black;background:#081e29}
    input[type=radio],input[type=checkbox]{appearance:none;width:20px;height:20px;box-shadow:inset 0 0 0 3px #ffe0ab}
    input[type=radio]{border-radius:50%}
  </style><h1>Films</h1>
  <label><input type=radio value=friday checked>Friday</label>
  <label><input type=checkbox value=notify checked>Reminder</label>`);
  const audit = () => measureReadability(page, { fullPage: true }, { viewport: 'desktop' });
  const clean = await audit();
  assert.equal(clean.errors, 0, JSON.stringify(clean));
  assert.equal(clean.samples, 3);
  await page.evaluate(() => {
    document.querySelector('label').style.color = '#ffe0ab';
    document.body.insertAdjacentHTML('beforeend', '<input type=text aria-label="Film" value="Test">');
  });
  const errors = (await audit()).findings.filter(f => f.code === 'text-contrast');
  assert.deepEqual(errors.map(f => f.text), ['Friday', 'Film']);
});

test('independent prototype jobs preserve order, limit concurrency and drain siblings on failure', async () => {
  await assert.rejects(parallelJobs([1], 0, undefined, () => assert.fail()), /parallel job limit/);
  const gate = Promise.withResolvers();
  const active = new Set();
  let peak = 0;
  const output = await parallelJobs([1, 2, 3], 2, undefined, async n => {
    active.add(n);
    peak = Math.max(peak, active.size);
    if (n === 1) await gate.promise;
    if (n === 3) gate.resolve();
    active.delete(n);
    return n;
  });
  assert.equal(peak, 2);
  assert.deepEqual(output, [1, 2, 3]);
  const started = [];
  let drained = false;
  await assert.rejects(parallelJobs([1, 2, 3], 2, undefined, async (n, signal) => {
    started.push(n);
    if (n === 2) throw new Error('render failed');
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    await new Promise(resolve => setImmediate(resolve));
    drained = true;
  }), /render failed/);
  assert.deepEqual(started, [1, 2]);
  assert.ok(drained);
  await assert.rejects(parallelJobs([1], 1, AbortSignal.abort(), () => assert.fail()), { name: 'AbortError' });
});

test('prototype image plans keep original authoring for dependent, invalid and revision work', () => {
  const run = { mode: 'new', protocolVersion: 9, platforms: ['web'] };
  const visual = { id: 'art', label: 'Art', prompt: 'Deep blue water' };
  const plan = { logo: 'Wave', visuals: [visual] };
  const catalog = { pages: [{ surface: 'product' }], prototypeArt: plan };
  const jobs = (patch, change, medium) => plannedArtwork({ ...run, ...patch }, { ...catalog, ...change }, medium);
  assert.deepEqual(jobs().map(job => job.reference), ['brand/logo.png', 'visuals/art.png']);
  for (const patch of [{ mode: 'incremental' }, { prototypeReview: { feedback: 'Update' } },
    { platforms: ['mobile'] }, { protocolVersion: 8 }]) assert.deepEqual(jobs(patch), []);
  assert.deepEqual(jobs({}, { pages: [{ surface: 'landing' }] }), []);
  assert.deepEqual(jobs({}, {}, 'product-ui-stage'), []);
  for (const prototypeArt of [undefined, { ...plan, visuals: [visual, visual] },
    { ...plan, visuals: [{ ...visual, id: '../other' }] }]) {
    assert.deepEqual(jobs({}, { prototypeArt }), []);
  }
  const current = { protocolVersion: 19 };
  const noLogo = { prototypeArt: { ...plan, logo: null } };
  assert.deepEqual(jobs(current, noLogo, 'product-ui-stage').map(job => job.reference), ['visuals/art.png']);
  assert.deepEqual(jobs(current, { prototypeArt: { logo: null, visuals: [] } }), []);
  assert.deepEqual(jobs(current, { prototypeArt: { logo: 'Wave', visuals: [] } }).map(job => job.reference), ['brand/logo.png']);
  const optionalLogo = jobs({}, { prototypeArt: { ...plan, logo: null } });
  assert.deepEqual(optionalLogo.map(job => job.reference), ['visuals/art.png']);
});

test('worker pairs concurrent PNGs with original prompts while authoring HTML', { timeout: 5000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-artwork-'));
  for (const name of ['CODEX_HOME', 'APPFOUNDRY_IMAGE_CONCURRENCY']) {
    const old = process.env[name];
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  t.after(() => rm(home, { recursive: true, force: true }));
  process.env.CODEX_HOME = home;
  process.env.APPFOUNDRY_IMAGE_CONCURRENCY = '2';
  const jobs = [
    { logo: true, prompt: 'Film', reference: brandLogoReference },
    { id: 'sea', label: 'Sea', prompt: 'Sea', reference: visualAssetReference('sea') },
  ];
  const files = [transparentPng, opaquePng];
  const threads = await Promise.all(files.map(async (png, i) => {
    const id = '11111111-1111-4111-8111-11111111111' + i;
    const dir = join(home, 'generated_images', id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'image.png'), png);
    return id;
  }));
  const started = Promise.withResolvers();
  const both = Promise.withResolvers();
  const calls = [];
  const result = await authorWithArtwork(jobs, async () => {
    started.resolve();
    await both.promise;
    return 'page';
  }, async (pass, options, detail) => {
    await started.promise;
    const i = jobs.findIndex(job => job.reference === detail.reference);
    assert.equal(options.sandbox, 'read-only');
    assert.equal(options.imageGeneration, true);
    assert.equal(JSON.parse(options.prompt.split('Image description JSON:')[1]), jobs[i].prompt);
    assert.doesNotMatch(options.prompt, /DESIGN\.md|regeneratedVisuals/);
    assert.match(options.prompt, i ? /Full-Bleed Scenes/ : /Brand Logo/);
    assert.doesNotMatch(options.prompt, i ? /Brand Logo/ : /Full-Bleed Scenes/);
    options.onThreadStarted(threads[i]);
    calls.push(pass);
    if (i === 1) both.resolve();
    else await both.promise;
    return { questions: [] };
  }, undefined, undefined, { protocolVersion: 34 });
  assert.deepEqual(calls, ['brand-image', 'visual-image']);
  assert.equal(result.draft, 'page');
  assert.deepEqual(result.artwork.logo, transparentPng);
  assert.deepEqual(result.artwork.visuals, [{ id: 'sea', label: 'Sea', bytes: opaquePng }]);
  process.env.APPFOUNDRY_IMAGE_CONCURRENCY = '1';
  assert.equal(imageConcurrency(), 1);
  assert.deepEqual(await authorWithArtwork(jobs, () => 'single author', () => assert.fail()), { draft: 'single author' });
  process.env.APPFOUNDRY_IMAGE_CONCURRENCY = '0';
  assert.throws(imageConcurrency, /APPFOUNDRY_IMAGE_CONCURRENCY/);
});

test('a missing planned path requests repair before dropping the generated image', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-missing-art-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  await writeFile(join(cwd, paths.prototype, '_tokens.css'), 'body{margin:0}');
  await writeFile(join(cwd, paths.prototype, 'films.html'), '<img src="visuals/ocean.png" alt="">');
  await assert.rejects(capturePrototypes({
    cwd, run: { id: 'product', mode: 'new', protocolVersion: 9, platforms: ['web'] },
    catalog: { pages: [{ id: 'films', platform: 'web', surface: 'product', title: 'Films' }] },
    generatedVisuals: [{ id: 'sea', label: 'Sea', bytes: opaquePng }], plannedVisuals: ['visuals/sea.png'],
  }), /planned visual paths.*visuals\/sea.png/);
});

test('embedPrototypeAssets embeds brand logo and arbitrary generated visuals across img, source, svg and css', () => {
  const assets = new Map([
    [brandLogoReference, 'data:image/png;base64,LOGO'],
    [visualAssetReference('hero-scene'), 'data:image/png;base64,HERO'],
    [visualAssetReference('detail-card'), 'data:image/png;base64,CARD'],
  ]);
  const html = [
    `<img src="${brandLogoReference}" alt="Brand">`,
    '<picture><source srcset="./visuals/hero-scene.png 1x, visuals/detail-card.png 2x"><img src="visuals/hero-scene.png" alt="Hero"></picture>',
    '<img src="brand/logo.png" srcset="data:image/png;base64,ABC 1x, ./visuals/hero-scene.png 2x">',
    '<svg><image href="./visuals/detail-card.png"/></svg>',
    '<style>.a{background:url("visuals/hero-scene.png")}.b{background:url(../visuals/hero-scene.png)}</style>',
  ].join('\n');
  const embedded = embedPrototypeAssets(html, assets);
  assert.match(embedded, /src="data:image\/png;base64,LOGO"/);
  assert.match(embedded, /data:image\/png;base64,ABC 1x, data:image\/png;base64,HERO 2x/);
  assert.equal(embedded.split('data:image/png;base64,HERO').length - 1, 4);
  assert.equal(embedded.split('data:image/png;base64,CARD').length - 1, 2);
  assert.match(embedded, /url\(\.\.\/visuals\/hero-scene\.png\)/);
});

test('oversized full-page captures retain the original and publish a bounded review image', { skip: unavailable }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-review-preview-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const browser = await launchChromium();
  let noise;
  try {
    const page = await browser.newPage();
    noise = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1400;
      canvas.height = 1000;
      const ctx = canvas.getContext('2d');
      const pixels = ctx.createImageData(canvas.width, canvas.height);
      for (let i = 0; i < pixels.data.length; i += 4) {
        pixels.data[i] = Math.random() * 256;
        pixels.data[i + 1] = Math.random() * 256;
        pixels.data[i + 2] = Math.random() * 256;
        pixels.data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
      return canvas.toDataURL().split(',')[1];
    });
  } finally { await browser.close(); }
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  await writeFile(join(cwd, paths.prototype, 'photo.html'), '<!doctype html><meta name="viewport" content="width=device-width"><body><h1>Preview sizes</h1><img style="max-width:100%" srcset="visuals/photo.png 1x"></body>');
  const capture = await capturePrototypes({ cwd, catalog: { pages: [{ id: 'photo', title: 'Photo', platform: 'web' }] },
    run: { id: 'preview', mode: 'new', protocolVersion: 7, platforms: ['web'] },
    generatedVisuals: [{ id: 'photo', label: 'Photo', bytes: Buffer.from(noise, 'base64') }] });
  const original = capture.newImages.find(entry => entry.viewport === 'desktop').path;
  assert.ok((await readFile(join(cwd, original))).length > MAX_ARTIFACT_BYTES);
  assert.ok(capture.checkpointPaths.includes(original));
  const preview = capture.artifacts.find(entry => entry.path.endsWith('desktop.preview.jpg'));
  const bytes = await readFile(join(cwd, preview.path));
  assert.ok(bytes.length <= MAX_ARTIFACT_BYTES && bytes.readUInt16BE(0) === 0xffd8);

  const png = Buffer.from(noise, 'base64');
  const refs = await Promise.all([png, transparentPng, opaquePng].map(async (image, i) => {
    const number = i + 1;
    const source = join(cwd, 'study-' + number + '.png');
    await writeFile(source, image);
    return { number, source, label: 'Study ' + number, path: paths.prototype + '/concepts/reference-' + number + '.png',
      sha256: createHash('sha256').update(image).digest('hex') };
  }));
  const [first] = await publishConcepts(cwd, 'preview', refs, capture);
  assert.ok(capture.checkpointPaths.includes(first.path));
  assert.deepEqual(await readFile(join(cwd, first.path)), png);
  const studyPreview = await readFile(join(cwd, first.preview));
  assert.ok(studyPreview.length <= MAX_ARTIFACT_BYTES && studyPreview.readUInt16BE(0) === 0xffd8);
  assert.ok(capture.artifacts.some(entry => entry.path === first.preview && entry.kind === 'image'));
  const next = refs.slice(0, 2);
  await writeFile(next[0].source, opaquePng);
  await assert.rejects(publishConcepts(cwd, 'revision', next, capture), /changed during/);
  next[0].sha256 = refs[2].sha256;
  await publishConcepts(cwd, 'revision', next, { artifacts: [], checkpointPaths: [] });
  for (const stale of [first.preview, refs[2].path]) {
    await assert.rejects(readFile(join(cwd, stale)), { code: 'ENOENT' });
  }
  const index = JSON.parse(await readFile(join(cwd, conceptIndex)));
  assert.equal(index.references.length, 2);
  assert.ok(index.references.every(ref => !ref.preview && !ref.source));
});

test('readGeneratedVisuals supports unlimited visual assets via generation order or explicit sourceFile and rejects escapes', async (t) => {
  const prevHome = process.env.CODEX_HOME;
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-visuals-unit-'));
  process.env.CODEX_HOME = home;
  t.after(async () => {
    if (prevHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevHome;
    await rm(home, { recursive: true, force: true });
  });

  const threadId = '11111111-2222-4333-8444-555555555555';
  const dir = join(home, 'generated_images', threadId);
  await mkdir(dir, { recursive: true });
  const names = ['img-01.png', 'img-02.png', 'img-03.png', 'img-04.png', 'img-05.png'];
  for (let i = 0; i < names.length; i++) {
    const file = join(dir, names[i]);
    await writeFile(file, i === 0 ? transparentPng : opaquePng);
    const stamp = new Date(1_700_000_000_000 + i * 5_000);
    await utimes(file, stamp, stamp);
  }

  // Brand logo + 4 custom visuals matched cleanly (no count cap)
  const result = await readGeneratedVisuals(threadId, {
    logoRequested: true,
    visualAssets: [
      { id: 'hero-stage', label: 'Hero stage visual', sourceFile: '' },
      { id: 'workflow-scene', label: 'Workflow scene', sourceFile: 'img-05.png' },
      { id: 'evidence-detail', label: 'Evidence detail', sourceFile: '' },
      { id: 'mobile-preview', label: 'Mobile preview', sourceFile: '' },
    ],
  });
  assert.deepEqual(result.logo, transparentPng);
  assert.deepEqual(result.visuals.map(({ id }) => id), ['hero-stage', 'workflow-scene', 'evidence-detail', 'mobile-preview']);
  assert.ok(result.visuals.every(({ bytes }) => bytes.equals(opaquePng)));

  // The image tool can report its canonical output path instead of a basename.
  const sourceFile = await realpath(join(dir, names[0]));
  const fromTool = { id: 'scene', label: 'Scene', sourceFile };
  const absolute = await readGeneratedVisuals(threadId, { visualAssets: [fromTool] });
  assert.deepEqual(absolute.visuals[0].bytes, transparentPng);
  await assert.rejects(readGeneratedVisuals(threadId, {
    visualAssets: [fromTool, { id: 'second', label: 'Second', sourceFile: names[0] }],
  }), /duplicate generated visual PNG/);
  for (const other of [sourceFile.replace(threadId, '00000000-0000-4000-8000-000000000000'),
    sourceFile.replace(names[0], `../${threadId}/${names[0]}`), join(home, names[0])]) {
    await assert.rejects(readGeneratedVisuals(threadId, {
      visualAssets: [{ ...fromTool, sourceFile: other }],
    }), /Invalid generated visual sourceFile/);
  }

  // Reject path traversal IDs and invalid sourceFile
  await assert.rejects(readGeneratedVisuals(threadId, {
    logoRequested: false,
    visualAssets: [{ id: '../escape', label: 'Bad', sourceFile: 'img-02.png' }],
  }), /lower-kebab-case/);
  await assert.rejects(readGeneratedVisuals(threadId, {
    logoRequested: false,
    visualAssets: [{ id: 'hero-stage', label: 'Bad file', sourceFile: '../outside.png' }],
  }), /Invalid generated visual sourceFile/);
  await assert.rejects(readGeneratedVisuals(threadId, {
    logoRequested: true,
    visualAssets: [{ id: 'only-one', label: 'Missing others', sourceFile: '' }],
  }), /Generated 5 unmatched PNG/);
});

test('v8 prototype publishes unlimited visual assets, embeds them offline, freezes them, and hands them off to frontend', {
  skip: unavailable,
}, async (t) => {
  setConceptMode(t, '0');
  const prevHome = process.env.CODEX_HOME;
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-v8-visuals-home-'));
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-v8-visuals-repo-'));
  process.env.CODEX_HOME = home;
  t.after(async () => {
    if (prevHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevHome;
    await rm(home, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  });

  const git = (...args) => execFileSync('git', [
    '-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', ...args,
  ]);
  const put = async (file, value) => {
    const dest = join(cwd, file);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2));
  };

  await put(paths.product, '# AppFoundry Landing');
  await put(paths.brief, {
    version: 1,
    audiences: [{ id: 'builder', name: 'Developer', needs: ['Evaluate pipeline'] }],
    flows: [{
      id: 'evaluate', platform: 'web', audienceId: 'builder', trigger: 'Visit landing',
      steps: ['Read offer', 'Open setup'], success: 'Starts local setup', edgeCases: ['Small viewport'],
    }],
    changedFlowIds: ['evaluate'],
  });
  await put(paths.design, '# Design');
  await put(paths.specification, '# Guidelines');
  await put(paths.tokens, tokens);
  await put(paths.screenDoc, '# Screens');
  await put(paths.pages, {
    version: 1,
    pages: [{
      id: 'landing', title: 'Landing', route: '/', platform: 'web', surface: 'landing',
      visualReferenceAudience: 'tob', flowIds: ['evaluate'], states: ['default'],
      layoutArchetype: 'editorial-landing', primaryFocalPoint: 'Headline and bespoke artwork',
      primaryAction: 'Start locally',
      hierarchy: { p0: ['Headline', 'Primary CTA', 'Hero artwork'], p1: ['Workflow scenes'], p2: ['Footer'] },
      transitions: [{ pattern: 'none', reason: 'Single-page landing' }],
      sectionChoreography: [
        { section: 'hero', pattern: 'hero-choreography' },
        { section: 'demo', pattern: 'interactive-showcase' },
        { section: 'scenes', pattern: 'scroll-depth' },
      ],
    }],
    changedPageIds: ['landing'],
  });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'Baseline v8 landing');

  const thread1 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const genDir1 = join(home, 'generated_images', thread1);
  await mkdir(genDir1, { recursive: true });

  const browser = await launchChromium();
  t.after(() => browser.close());
  const helperPage = await browser.newPage();
  const makeSolidPng = async (color) => Buffer.from(await helperPage.evaluate((fill) => {
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const ctx = c.getContext('2d');
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 96, 96);
    return c.toDataURL('image/png').split(',')[1];
  }, color), 'base64');

  // Use a valid, high-detail PNG that exceeds both the preview cap and the previous stage file limit.
  const heroArt = Buffer.from(await helperPage.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 1400;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(canvas.width, canvas.height);
    let random = 123456789;
    for (let offset = 0; offset < image.data.length; offset += 4) {
      random ^= random << 13;
      random ^= random >>> 17;
      random ^= random << 5;
      image.data[offset] = random & 255;
      image.data[offset + 1] = (random >>> 8) & 255;
      image.data[offset + 2] = (random >>> 16) & 255;
      image.data[offset + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    ctx.fillStyle = '#A8411E';
    ctx.fillRect(0, 0, 32, 32);
    return canvas.toDataURL('image/png').split(',')[1];
  }), 'base64');
  assert.ok(heroArt.length > 5_000_000);

  const screenshotPixel = (bytes) => helperPage.evaluate(async (base64) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 16, 216, 1, 1, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  }, bytes.toString('base64'));
  const sceneArt1 = await makeSolidPng('#185E45');
  const sceneArt2 = await makeSolidPng('#1F5799');
  const sceneArt3 = await makeSolidPng('#7C4D08');
  const initialFiles = [
    ['01-logo.png', transparentPng],
    ['02-hero.png', heroArt],
    ['03-scene-a.png', sceneArt1],
    ['04-scene-b.png', sceneArt2],
    ['05-scene-c.png', sceneArt3],
  ];
  for (let i = 0; i < initialFiles.length; i++) {
    const file = join(genDir1, initialFiles[i][0]);
    await writeFile(file, initialFiles[i][1]);
    const stamp = new Date(1_700_000_000_000 + i * 5_000);
    await utimes(file, stamp, stamp);
  }

  const cliPath = join(home, 'v8-proto-cli.cjs');
  await writeFile(cliPath, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const data = JSON.parse(prompt.split('\\nRequest data:\\n')[1]);
const outPath = args[args.indexOf('--output-last-message') + 1];

if (data.visualSelfReview) {
  assert.match(data.visualSelfReview.instructions, /complex-backgrounds/);
  assert.match(data.visualSelfReview.instructions, /generated visual assets/);
  fs.writeFileSync(outPath, JSON.stringify({ summary: 'Reviewed visuals and readability.', questions: [] }));
  process.exit(0);
}

if (data.ownedPaths) {
  const images = args.flatMap((v, i) => v === '--image' ? [args[i + 1]] : []);
  fs.writeFileSync(${JSON.stringify(join(home, 'frontend-capture.json'))}, JSON.stringify({ data, images }));
  fs.writeFileSync(outPath, JSON.stringify({ summary: 'Frontend inspected visuals.', questions: [] }));
  process.exit(0);
}

assert.match(data.visualAssetsDesign, /Choose whether generated artwork/);
assert.equal(data.visualArtDirection, undefined);
assert.equal(data.referenceLookup, undefined);
console.log(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(thread1)} }));
fs.mkdirSync('.appfoundry/prototype', { recursive: true });
fs.writeFileSync('.appfoundry/prototype/_tokens.css', ':root{--bg:#EAECE7;--ink:#1B2321;--accent:#A8411E;--on-accent:#FFFFFF;} body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui;} h1{font-size:36px;margin:0 0 12px;} a[data-primary-action]{display:inline-block;padding:12px 20px;background:var(--accent);color:var(--on-accent);text-decoration:none;}.hero-art{position:absolute;top:200px;left:0;width:100%;height:1400px;background:url("visuals/hero-keyvisual.png") no-repeat;}');
const makeDoc = (lang, heading, cta) => '<!doctype html><html lang="' + lang + '"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="_tokens.css"></head><body>'
  + '<header><img src="brand/logo.png" width="32" height="32" alt="AppFoundry"><nav data-locale-switcher><a href="landing.html" hreflang="zh-CN">中文</a> <a href="landing.en.html" hreflang="en">English</a></nav></header>'
  + '<main><h1>' + heading + '</h1><a href="#start" data-primary-action>' + cta + '</a>'
  + '<div class="hero-art" role="img" aria-label="Hero"></div><div><img src="visuals/workflow-scene.png" width="96" height="96" alt="Workflow"><img src="visuals/verify-scene.png" width="96" height="96" alt="Verify"><img src="visuals/delivery-scene.png" width="96" height="96" alt="Delivery"></div>'
  + '</main></body></html>';
fs.writeFileSync('.appfoundry/prototype/landing.html', makeDoc('zh-CN', '规格先行，验证交付', '立即开始'));
fs.writeFileSync('.appfoundry/prototype/landing.en.html', makeDoc('en', 'Freeze the spec', 'Start locally'));
fs.writeFileSync(outPath, JSON.stringify({
  summary: 'Generated logo and 4 visual assets.',
  questions: [],
  logoRequested: true,
  visualAssets: [
    { id: 'hero-keyvisual', label: 'Hero key visual', sourceFile: '' },
    { id: 'workflow-scene', label: 'Workflow scene', sourceFile: '' },
    { id: 'verify-scene', label: 'Verify scene', sourceFile: '' },
    { id: 'delivery-scene', label: 'Delivery scene', sourceFile: '' },
  ],
}));
`, { mode: 0o700 });

  const run = { id: 'v8-landing-run', title: 'AppFoundry', idea: 'Landing', mode: 'new', platforms: ['web'], protocolVersion: 8 };
  const protoResult = await executeStage({ stage: 'prototype', cwd, cli: cliPath, run });
  const index = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.equal(index.logo.path, brandLogoPath);
  assert.equal(index.visualAssets.length, 4);
  assert.deepEqual(index.visualAssets.map(({ id }) => id), ['hero-keyvisual', 'workflow-scene', 'verify-scene', 'delivery-scene']);
  assert.deepEqual(await readFile(join(cwd, visualAssetPath('hero-keyvisual'))), heroArt);
  assert.deepEqual(await readFile(join(cwd, visualAssetPath('delivery-scene'))), sceneArt3);
  const desktop = index.images.find(image => image.viewport === 'desktop' && image.locale === 'zh');
  const screenshot = await readFile(join(cwd, desktop.path));
  assert.ok(screenshot.length > 5_000_000);
  assert.deepEqual(await screenshotPixel(screenshot), [168, 65, 30, 255]);
  for (const id of ['hero-keyvisual', 'workflow-scene', 'verify-scene', 'delivery-scene']) {
    const original = visualAssetPath(id);
    const published = id === 'hero-keyvisual' ? original.replace(/\.png$/, '.preview.webp') : original;
    assert.ok(protoResult.artifacts.some(({ path, kind }) => path === published && kind === 'image'));
    if (original !== published) {
      const preview = await readFile(join(cwd, published));
      assert.equal(preview.toString('ascii', 8, 12), 'WEBP');
      assert.ok(preview.length <= MAX_ARTIFACT_BYTES);
      assert.ok(protoResult.checkpointPaths.includes(original));
    }
  }

  // Freeze specification and verify all 4 generated visual PNGs are SHA-256 protected in frozen-spec.json
  await put(paths.api, '# API');
  await put(paths.openapi, { openapi: '3.1.0', info: { title: 'Landing', version: '1.0.0' }, paths: {} });
  await put(paths.fixtures, { version: 1, operations: {} });
  await put(paths.acceptance, '# Acceptance');
  await put(paths.implementation, { version: 1, frontend: ['site'], backend: [] });
  await put(planPaths.dag, { version: 1, stages: [] });
  await put(planPaths.architecture, {
    version: 1, adapters: [],
    targets: [{ platform: 'web', componentId: 'landing-web', stack: 'HTML', workspace: '.', build: 'npm run build', deployment: 'Static' }],
    components: [{ id: 'landing-web', type: 'web', responsibility: 'Serve landing page' }],
    decisions: [{ id: 'static', decision: 'Static site', rationale: 'Fast public page' }],
    uiSurfaces: [{ platform: 'web', surface: 'landing', entryFile: 'site/index.html' }],
  });
  await put(planPaths.acceptance, {
    version: 1,
    cases: [
      { id: 'evaluate-works', platform: 'web', flowIds: ['evaluate'], kind: 'functional', steps: ['Open page'], expected: 'Setup visible' },
      { id: 'brand-logo-web', platform: 'web', flowIds: ['evaluate'], kind: 'ui', steps: ['Check header'], expected: 'Logo renders' },
      { id: 'web-i18n-landing', platform: 'web', flowIds: ['evaluate'], kind: 'ui', steps: ['Switch locale'], expected: 'English renders' },
      { id: 'public-no-secrets', platform: 'web', flowIds: ['evaluate'], kind: 'security', steps: ['Inspect HTML'], expected: 'No secrets' },
    ],
  });
  await assert.rejects(sealStagePlan(cwd, run), /Landing page landing needs/);
  const acceptance = JSON.parse(await readFile(join(cwd, planPaths.acceptance), 'utf8'));
  const [plannedPage] = JSON.parse(await readFile(join(cwd, paths.pages), 'utf8')).pages;
  const landing = { pageId: 'landing', signedOut: 'The heading is visible in a fresh guest context.',
    primaryAction: { label: plannedPage.primaryAction, expected: 'Set up locally reaches the setup section.' }, widths: [390, 1440],
    normalMotion: 'Every section is visible after scroll.', reducedMotion: 'All sections and the CTA work immediately.' };
  acceptance.cases.push({ id: 'guest-setup', platform: 'web', kind: 'ui', flowIds: ['evaluate'],
    steps: ['Open the public page and activate the main setup link.'], expected: landing.primaryAction.expected, landing });
  await put(planPaths.acceptance, acceptance);
  await assert.rejects(sealStagePlan(cwd, run), /widths/);
  landing.widths.push(768);
  await put(planPaths.acceptance, acceptance);
  const sealed = await sealStagePlan(cwd, run);
  const freeze = JSON.parse(await readFile(join(cwd, planPaths.freeze), 'utf8'));
  for (const id of ['hero-keyvisual', 'workflow-scene', 'verify-scene', 'delivery-scene']) {
    assert.ok(Object.hasOwn(freeze.files, visualAssetPath(id)), `frozen-spec must include ${id}`);
  }
  await verifyFreeze(cwd, { ...run, planDigest: sealed.digest });
  git('add', '.');
  git('commit', '-qm', 'Freeze contracts and visual assets');

  // Frontend receives visualAssets, handoff instructions, and attached PNG paths
  await executeStage({ stage: 'frontend', cwd, cli: cliPath, run: { ...run, planDigest: sealed.digest } });
  const frontendProbe = JSON.parse(await readFile(join(home, 'frontend-capture.json'), 'utf8'));
  assert.equal(frontendProbe.data.visualAssets.length, 4);
  assert.match(frontendProbe.data.visualAssetsHandoff, /prototype\/visuals/);
  for (const id of ['hero-keyvisual', 'workflow-scene', 'verify-scene', 'delivery-scene']) {
    assert.ok(frontendProbe.images.includes(await realpath(join(cwd, visualAssetPath(id)))));
  }

  // Incremental run can add more visual assets without touching the existing brand logo
  const thread2 = '22222222-3333-4444-8555-666666666666';
  const genDir2 = join(home, 'generated_images', thread2);
  await mkdir(genDir2, { recursive: true });
  const extraScene = await makeSolidPng('#5143AA');
  await writeFile(join(genDir2, 'extra-scene.png'), extraScene);
  const incCliPath = join(home, 'v8-inc-cli.cjs');
  await writeFile(incCliPath, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const data = JSON.parse(prompt.split('\\nRequest data:\\n')[1]);
const outPath = args[args.indexOf('--output-last-message') + 1];
if (data.visualSelfReview) {
  fs.writeFileSync(outPath, JSON.stringify({ summary: 'Reviewed incremental visual.', questions: [] }));
  process.exit(0);
}
console.log(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(thread2)} }));
const appendImg = (p) => fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('</main>', '<img src="visuals/extra-scene.png" width="96" height="96" alt="Extra"></main>'));
appendImg('.appfoundry/prototype/landing.html');
appendImg('.appfoundry/prototype/landing.en.html');
fs.writeFileSync(outPath, JSON.stringify({
  summary: 'Added 5th visual asset while keeping logo.',
  questions: [],
  logoRequested: false,
  visualAssets: [{ id: 'extra-scene', label: 'Extra architectural scene', sourceFile: 'extra-scene.png' }],
}));
`, { mode: 0o700 });

  await executeStage({
    stage: 'prototype', cwd, cli: incCliPath,
    run: { ...run, id: 'v8-landing-inc', mode: 'incremental' },
  });
  const updatedIndex = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.equal(updatedIndex.logo.runId, run.id, 'Existing brand logo is preserved');
  assert.equal(updatedIndex.visualAssets.length, 5, '5th visual asset is added with no cap');
  assert.deepEqual(await readFile(join(cwd, visualAssetPath('extra-scene'))), extraScene);

  // Updating artwork referenced only by shared CSS also refreshes retained language variants.
  const catalog = JSON.parse(await readFile(join(cwd, paths.pages), 'utf8'));
  const recaptured = await capturePrototypes({
    cwd, catalog: { ...catalog, changedPageIds: [] }, run: { ...run, id: 'artwork-revision', mode: 'incremental' },
    generatedVisuals: [{ id: 'hero-keyvisual', label: 'Updated hero', bytes: extraScene }],
  });
  const retainedEnglish = recaptured.newImages.find(image => image.viewport === 'desktop' && image.locale === 'en');
  assert.ok(retainedEnglish);
  assert.deepEqual(await screenshotPixel(await readFile(join(cwd, retainedEnglish.path))), [81, 67, 170, 255]);
  const oldPixels = await readFile(join(cwd, retainedEnglish.path));
  const sheet = join(cwd, paths.prototype, '_tokens.css');
  await writeFile(sheet, (await readFile(sheet, 'utf8')) + '\nbody{border-top:12px solid #000}');
  const cssOnly = await capturePrototypes({ cwd, catalog: { ...catalog, changedPageIds: [] },
    run: { ...run, id: 'css-revision', mode: 'incremental' } });
  assert.ok(cssOnly.newImages.some(image => image.path === retainedEnglish.path && image.renderRunId === 'css-revision'));
  assert.notDeepEqual(await readFile(join(cwd, retainedEnglish.path)), oldPixels);

  // Removing the final CSS reference drops the original, its large review preview and the index entry.
  await writeFile(sheet, (await readFile(sheet, 'utf8')).replace('url("visuals/hero-keyvisual.png")', 'none'));
  await capturePrototypes({ cwd, catalog, run: { ...run, id: 'remove-hero', mode: 'incremental' } });
  const pruned = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.equal(pruned.visualAssets.some(asset => asset.id === 'hero-keyvisual'), false);
  assert.ok(pruned.visualAssets.some(asset => asset.id === 'extra-scene' && asset.pageIds.includes('landing')));
  for (const suffix of ['.png', '.preview.webp']) {
    await assert.rejects(readFile(join(cwd, paths.prototype, 'visuals/hero-keyvisual' + suffix)), { code: 'ENOENT' });
  }
});

test('v8 prototype visual self-review can selectively regenerate a flawed visual asset while preserving logo and other visuals', {
  skip: unavailable,
}, async (t) => {
  setConceptMode(t, '0');
  const prevHome = process.env.CODEX_HOME;
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-v8-regen-home-'));
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-v8-regen-repo-'));
  process.env.CODEX_HOME = home;
  t.after(async () => {
    if (prevHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevHome;
    await rm(home, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  });

  const git = (...args) => execFileSync('git', [
    '-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', ...args,
  ]);
  const put = async (file, value) => {
    const dest = join(cwd, file);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2));
  };

  await put(paths.product, '# Solstice Roasters Landing');
  await put(paths.brief, {
    version: 1,
    audiences: [{ id: 'buyer', name: 'Coffee lover', needs: ['Choose tasting box'] }],
    flows: [{
      id: 'order', platform: 'web', audienceId: 'buyer', trigger: 'Visit landing',
      steps: ['Browse roast', 'Pick box'], success: 'Box configured', edgeCases: ['Small viewport'],
    }],
    changedFlowIds: ['order'],
  });
  await put(paths.design, '# Design\n## Visual Art Direction Brief\nWarm pour-over photography.');
  await put(paths.specification, '# Guidelines');
  await put(paths.tokens, tokens);
  await put(paths.screenDoc, '# Screens');
  await put(paths.pages, {
    version: 1,
    pages: [{
      id: 'landing', title: 'Landing', route: '/', platform: 'web', surface: 'landing',
      visualReferenceAudience: 'toc', flowIds: ['order'], states: ['default'],
      layoutArchetype: 'editorial-landing', primaryFocalPoint: 'Headline and coffee hero photography',
      primaryAction: 'Order tasting box',
      hierarchy: { p0: ['Headline', 'Primary CTA', 'Hero photo'], p1: ['Origin card'], p2: ['Footer'] },
      transitions: [{ pattern: 'none', reason: 'Single-page landing' }],
      sectionChoreography: [{ section: 'hero', pattern: 'hero-choreography' }],
    }],
    changedPageIds: ['landing'],
  });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'Baseline regen landing');

  const browser = await launchChromium();
  t.after(() => browser.close());
  const helperPage = await browser.newPage();
  const makeSolidPng = async (color) => Buffer.from(await helperPage.evaluate((fill) => {
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const ctx = c.getContext('2d');
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 96, 96);
    return c.toDataURL('image/png').split(',')[1];
  }, color), 'base64');

  const samplePixel = (bytes, x, y) => helperPage.evaluate(async ([base64, px, py]) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, px, py, 1, 1, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  }, [bytes.toString('base64'), x, y]);

  const initialHero = await makeSolidPng('#A8411E');
  const keptDetail = await makeSolidPng('#185E45');
  const regeneratedHero = await makeSolidPng('#2B6CB0');

  const pass1Thread = '33333333-4444-4555-8666-777777777777';
  const refineThread = '44444444-5555-4666-8777-888888888888';
  await mkdir(join(home, 'generated_images', pass1Thread), { recursive: true });
  await mkdir(join(home, 'generated_images', refineThread), { recursive: true });

  const pass1Files = [
    ['01-logo.png', transparentPng],
    ['02-hero.png', initialHero],
    ['03-detail.png', keptDetail],
  ];
  for (let i = 0; i < pass1Files.length; i++) {
    const file = join(home, 'generated_images', pass1Thread, pass1Files[i][0]);
    await writeFile(file, pass1Files[i][1]);
    const stamp = new Date(1_700_000_000_000 + i * 5_000);
    await utimes(file, stamp, stamp);
  }
  await writeFile(join(home, 'generated_images', refineThread, 'regen-hero.png'), regeneratedHero);

  const cliPath = join(home, 'v8-regen-cli.cjs');
  await writeFile(cliPath, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const data = JSON.parse(prompt.split('\\nRequest data:\\n')[1]);
const outPath = args[args.indexOf('--output-last-message') + 1];

if (data.visualSelfReview) {
  assert.equal(args[args.indexOf('--enable') + 1], 'image_generation');
  const schema = JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
  assert.ok(schema.required.includes('regeneratedVisuals'));
  assert.equal(data.visualArtDirection, undefined);
  assert.deepEqual(data.visualSelfReview.existingVisualAssets.map((a) => a.id), ['hero-scene', 'origin-detail']);
  console.log(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(refineThread)} }));
  fs.writeFileSync(outPath, JSON.stringify({
    summary: 'Selectively regenerated hero-scene to fix palette clash while keeping origin-detail and logo.',
    questions: [],
    regeneratedVisuals: [
      { id: 'hero-scene', label: 'Refined hero coffee scene', sourceFile: 'regen-hero.png' },
    ],
  }));
  process.exit(0);
}

console.log(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(pass1Thread)} }));
fs.mkdirSync('.appfoundry/prototype', { recursive: true });
fs.writeFileSync('.appfoundry/prototype/_tokens.css', ':root{--bg:#EAECE7;--ink:#1B2321;--accent:#A8411E;--on-accent:#FFFFFF;} body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui;} h1{font-size:36px;margin:0 0 12px;} a[data-primary-action]{display:inline-block;padding:12px 20px;background:var(--accent);color:var(--on-accent);text-decoration:none;} .hero-box{position:absolute;top:200px;left:0;width:96px;height:96px;} .detail-box{position:absolute;top:200px;left:120px;width:96px;height:96px;}');
const makeDoc = (lang, heading, cta) => '<!doctype html><html lang="' + lang + '"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="_tokens.css"></head><body>'
  + '<header><img src="brand/logo.png" width="32" height="32" alt="Solstice"><nav data-locale-switcher><a href="landing.html" hreflang="zh-CN">中文</a> <a href="landing.en.html" hreflang="en">English</a></nav></header>'
  + '<main><h1>' + heading + '</h1><a href="#order" data-primary-action>' + cta + '</a>'
  + '<img class="hero-box" src="visuals/hero-scene.png" width="96" height="96" alt="Hero">'
  + '<img class="detail-box" src="visuals/origin-detail.png" width="96" height="96" alt="Origin">'
  + '</main></body></html>';
fs.writeFileSync('.appfoundry/prototype/landing.html', makeDoc('zh-CN', '当季单品现烘', '定制首盒'));
fs.writeFileSync('.appfoundry/prototype/landing.en.html', makeDoc('en', 'Fresh seasonal roast', 'Order tasting box'));
fs.writeFileSync(outPath, JSON.stringify({
  summary: 'Generated initial logo and two visuals.',
  questions: [],
  logoRequested: true,
  visualAssets: [
    { id: 'hero-scene', label: 'Initial hero coffee scene', sourceFile: '' },
    { id: 'origin-detail', label: 'Origin flavor detail', sourceFile: '' },
  ],
}));
`, { mode: 0o700 });

  const run = { id: 'v8-regen-run', title: 'Solstice Roasters', idea: 'Single origin coffee subscription', mode: 'new', platforms: ['web'], protocolVersion: 8 };
  const result = await executeStage({ stage: 'prototype', cwd, cli: cliPath, run });
  const index = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));

  assert.equal(index.logo.path, brandLogoPath);
  assert.deepEqual(await readFile(join(cwd, brandLogoPath)), transparentPng, 'Brand logo remains intact');
  assert.equal(index.visualAssets.length, 2);
  assert.equal(index.visualAssets.find(({ id }) => id === 'hero-scene').label, 'Refined hero coffee scene');
  assert.deepEqual(await readFile(join(cwd, visualAssetPath('hero-scene'))), regeneratedHero, 'hero-scene PNG replaced selectively');
  assert.deepEqual(await readFile(join(cwd, visualAssetPath('origin-detail'))), keptDetail, 'origin-detail PNG preserved untouched');
  assert.ok(result.artifacts.some(({ path, kind }) => path === visualAssetPath('hero-scene') && kind === 'image'));

  const desktopZh = index.images.find((img) => img.viewport === 'desktop' && img.locale === 'zh');
  const desktopEn = index.images.find((img) => img.viewport === 'desktop' && img.locale === 'en');
  for (const shot of [desktopZh, desktopEn]) {
    const png = await readFile(join(cwd, shot.path));
    assert.deepEqual(await samplePixel(png, 20, 220), [43, 108, 176, 255], 'Regenerated hero renders in final screenshot');
    assert.deepEqual(await samplePixel(png, 140, 220), [24, 94, 69, 255], 'Kept detail visual still renders in final screenshot');
  }
});

test('v8 meta.visualMedium product-ui-stage locks prototype to brand logo only and disables scene regeneration', {
  skip: unavailable,
}, async (t) => {
  setConceptMode(t, '0');
  const prevHome = process.env.CODEX_HOME;
  const root = await mkdtemp(join(tmpdir(), 'appfoundry-ui-stage-only-'));
  const home = join(root, 'codex-home');
  const cwd = join(root, 'project');
  process.env.CODEX_HOME = home;
  t.after(async () => {
    if (prevHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevHome;
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(join(cwd, '.appfoundry'), { recursive: true });
  const put = async (rel, content) => {
    await mkdir(join(cwd, rel, '..'), { recursive: true });
    await writeFile(join(cwd, rel), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  };
  await put(paths.product, '# Product\nDevtool landing page.');
  await put(paths.brief, {
    version: 1,
    audiences: [{ id: 'eng', name: 'Engineer', needs: ['Inspect CI runs'] }],
    flows: [{ id: 'evaluate', platform: 'web', audienceId: 'eng', trigger: 'Open', steps: ['Read'], success: 'Start', edgeCases: ['Mobile'] }],
    changedFlowIds: ['evaluate'],
  });
  await put(paths.design, '# Design\n## Visual Art Direction Brief\nProduct UI Stages only.');
  await put(paths.specification, '# Guidelines\nStatic reduced motion.');
  await put(paths.tokens, {
    version: 1,
    meta: { styleId: 'modern-saas', motionStyleId: 'functional-motion', theme: 'light', density: 'comfortable', visualMedium: 'product-ui-stage' },
    color: {
      background: '#F3F6FA', surface: '#FFFFFF', surfaceSubtle: '#ECF2F8', text: '#172739', textMuted: '#4E6379',
      border: '#D7E0EA', borderControl: '#71859D', focus: '#306DEA', accent: '#164DB0', onAccent: '#FFFFFF',
      successText: '#1C6951', successBg: '#EDF8F2', warningText: '#885409', warningBg: '#FFF6DF',
      dangerText: '#A02C34', dangerBg: '#FFF0F0',
    },
    typography: {
      family: 'system-ui, sans-serif',
      sizes: { heading: 36, section: 22, body: 16, caption: 13 },
      lineHeights: { heading: 1.2, section: 1.3, body: 1.55, caption: 1.4 },
      measure: '62ch', locales: { zh: { bodyLineHeight: 1.6 } },
    },
    spacing: { sm: 8, md: 16, lg: 24 },
    motion: { duration: { fast: 100, normal: 160, panel: 220 }, easing: { standard: 'ease', enter: 'ease-out', exit: 'ease-in' }, reducedMotion: 'static', patterns: ['hero-choreography'] },
  });
  await put(paths.screenDoc, '# Screens\nLanding.');
  await put(paths.pages, {
    version: 1,
    pages: [{
      id: 'landing', title: 'Landing', route: '/', platform: 'web', surface: 'landing',
      visualReferenceAudience: 'tob', flowIds: ['evaluate'], states: ['default'],
      layoutArchetype: 'editorial-landing', primaryFocalPoint: 'Product UI Stage', primaryAction: '立即开始',
      hierarchy: { p0: ['Title', 'CTA'], p1: ['Stage'], p2: ['Footer'] },
      transitions: [{ pattern: 'none', reason: 'Single page' }],
      sectionChoreography: [{ section: 'hero', pattern: 'hero-choreography' }],
    }],
    changedPageIds: ['landing'],
  });
  const git = (...args) => execFileSync('git', [
    '-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=t@e.invalid', '-c', 'commit.gpgsign=false', ...args,
  ]);
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'Seed product-ui-stage fixture');

  const threadId = '44444444-4444-4444-8444-444444444444';
  await mkdir(join(home, 'generated_images', threadId), { recursive: true });
  await writeFile(join(home, 'generated_images', threadId, '01-logo.png'), opaquePng);
  const logoRetry = '66666666-6666-4666-8666-666666666666';
  await mkdir(join(home, 'generated_images', logoRetry), { recursive: true });
  await writeFile(join(home, 'generated_images', logoRetry, 'logo.png'), transparentPng);

  const cliPath = join(home, 'ui-stage-cli.cjs');
  const writeCli = (returnVisuals) => writeFile(cliPath, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const outPath = args[args.indexOf('--output-last-message') + 1];
if (prompt.includes('Regenerate only the transparent brand logo')) {
  assert.ok(args.includes('read-only') && args.includes('image_generation'));
  console.log(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(logoRetry)} }));
  fs.writeFileSync(outPath, JSON.stringify({ summary: 'Corrected alpha.', questions: [] }));
  process.exit(0);
}
const data = JSON.parse(prompt.split('\\nRequest data:\\n')[1]);

if (data.visualSelfReview) {
  assert.ok(!args.includes('image_generation'), 'Refinement must not enable image_generation for product-ui-stage');
  assert.match(data.visualSelfReview.instructions, /Never invoke image generation/);
  fs.writeFileSync(outPath, JSON.stringify({ summary: 'Reviewed UI stage prototype.', questions: [] }));
  process.exit(0);
}

console.log(JSON.stringify({ type: 'thread.started', thread_id: ${JSON.stringify(threadId)} }));
fs.mkdirSync('.appfoundry/prototype', { recursive: true });
fs.writeFileSync('.appfoundry/prototype/_tokens.css', ':root{--bg:#F3F6FA;--ink:#172739;--accent:#164DB0;--on:#FFFFFF;} body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui;padding:24px;} h1{font-size:36px;margin:0 0 12px;} a[data-primary-action]{display:inline-block;padding:12px 20px;background:var(--accent);color:var(--on);text-decoration:none;}');
const doc = (lang, h1, cta) => '<!doctype html><html lang="' + lang + '"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="_tokens.css"></head><body><header><img src="brand/logo.png" width="28" height="28" alt="Devtool"><nav data-locale-switcher><a href="landing.html" hreflang="zh-CN">中文</a> <a href="landing.en.html" hreflang="en">English</a></nav></header><main><h1>' + h1 + '</h1><a href="#start" data-primary-action>' + cta + '</a></main></body></html>';
fs.writeFileSync('.appfoundry/prototype/landing.html', doc('zh-CN', '构建可验证工作台', '立即开始'));
fs.writeFileSync('.appfoundry/prototype/landing.en.html', doc('en', 'Build verifiable workbenches', 'Start now'));
fs.writeFileSync(outPath, JSON.stringify({
  summary: 'Built UI stage prototype.',
  questions: [],
  logoRequested: true,
  visualAssets: ${JSON.stringify(returnVisuals)},
}));
`, { mode: 0o700 });

  const run = { id: 'ui-stage-run', title: 'Devtool', idea: 'Workbench', mode: 'new', platforms: ['web'], protocolVersion: 8 };

  await writeCli([{ id: 'off-theme-3d', label: 'Abstract 3D', sourceFile: '' }]);
  await assert.rejects(executeStage({ stage: 'prototype', cwd, cli: cliPath, run }), /meta\.visualMedium is "product-ui-stage"/);

  git('reset', '--hard', 'HEAD');
  git('clean', '-fd');

  delete process.env.APPFOUNDRY_VISUAL_CONCEPT;
  await writeCli([]);
  const calls = [];
  const result = await executeStage({ stage: 'prototype', cwd, cli: cliPath, run, onModelTiming: call => calls.push(call) });
  assert.deepEqual(calls.map(call => call.pass), ['generation', 'logo-repair', 'self-review']);
  assert.equal(result.concepts?.length ?? 0, 0);
  assert.deepEqual(await readFile(join(cwd, brandLogoPath)), transparentPng);
  const index = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.equal(index.logo.path, brandLogoPath);
  assert.equal(index.visualAssets?.length ?? 0, 0);
});

test('logo validation accepts soft alpha and rejects plates with transparent corners only', { skip: unavailable }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-logo-alpha-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const shape of ['plate', 'cross', 'symbol']) {
    const encoded = await page.evaluate(shape => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'rgba(0, 0, 0, .02)';
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = 'white';
      if (shape === 'plate') {
        ctx.beginPath();
        ctx.roundRect(0, 0, 64, 64, 18);
        ctx.fill();
      } else if (shape === 'cross') {
        ctx.fillRect(16, 0, 32, 64);
        ctx.fillRect(0, 16, 64, 32);
      } else ctx.fillRect(16, 16, 32, 32);
      return canvas.toDataURL().split(',')[1];
    }, shape);
    const publish = publishBrandLogo(cwd, page, Buffer.from(encoded, 'base64'), 'logo-test');
    if (shape === 'plate') await assert.rejects(publish, /transparent background/);
    else assert.equal((await publish).width, 64);
  }
});
