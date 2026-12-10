import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { launchChromium } from '../lib/browser-host.mjs';
import { appIconAssets, appIconExports, appIconSource } from '../lib/stage-app-icon.mjs';
import { brandLogoPath, brandLogoReference } from '../lib/stage-brand-logo.mjs';
import { paths } from '../lib/stage-files.mjs';
import { embedBrandLogo } from '../lib/stage-prototype.mjs';
import { executeStage } from '../lib/stages.mjs';
import { checkpointStage } from '../lib/workspace.mjs';

const run = { id: 'original', mode: 'new', platforms: ['web'], protocolVersion: 5 };
const unavailable = process.platform === 'win32' ? 'Executable fixture requires POSIX.'
  : !existsSync(chromium.executablePath()) ? 'Install Playwright Chromium to run prototype capture.' : false;
const svg = (mark) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${mark}</svg>`;
const background = '<rect width="1024" height="1024" fill="#13243b"/>';
const design = svg(background + '<path d="M512 220 802 768H222Z" fill="#e4b650"/>');

async function prototypeFixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-prototype-icon-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', [
    '-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', ...args,
  ]);
  async function put(path, value) {
    const file = join(cwd, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  async function cli({ icon, mode = 'new', supported = true, logoRequested, threadId } = {}) {
    const command = cwd + '-cli.cjs';
    t.after(() => rm(command, { force: true }));
    await writeFile(command, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(0, 'utf8').split('\\nRequest data:\\n')[1]);
assert.equal(data.mode, ${JSON.stringify(mode)});
if (${supported}) {
  assert.match(data.appIconDesign, /\\bapplication icon\\b/);
  if (data.mode === 'incremental') assert.match(data.appIconDesign, /confirmed product scope/);
} else assert.equal(data.appIconDesign, undefined);
const logoRequested = ${JSON.stringify(logoRequested)};
if (logoRequested !== undefined) {
  assert.match(data.brandLogoDesign, /built-in image_gen.*transparent_background=true/);
  assert.equal(args[args.indexOf('--enable') + 1], 'image_generation');
  const schemaPath = args[args.indexOf('--output-schema') + 1];
  assert.ok(JSON.parse(fs.readFileSync(schemaPath, 'utf8')).required.includes('logoRequested'));
  console.log(JSON.stringify({type: 'thread.started', thread_id: ${JSON.stringify(threadId)}}));
}
for (const {id} of data.pagesToPrototype) {
  const logo = logoRequested ? '<img src="${brandLogoReference}" alt="LeafShelf" width="64" height="64">' : '';
  fs.writeFileSync('.appfoundry/prototype/' + id + '.html',
    '<!doctype html><meta name="viewport" content="width=device-width"><body>' + logo + '<h1>Reading list</h1></body>');
}
const svg = ${JSON.stringify(icon)};
if (svg !== undefined) {
  fs.mkdirSync(${JSON.stringify(dirname(appIconSource))}, { recursive: true });
  fs.writeFileSync(${JSON.stringify(appIconSource)}, svg);
}
fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1], JSON.stringify({
  summary: 'Prototype complete', questions: [], logoRequested,
}));
`, { mode: 0o700 });
    return command;
  }
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  await put(paths.brief, {
    version: 1, audiences: [{ id: 'reader', name: 'Reader', needs: ['Read a saved article'] }],
    flows: [{ id: 'read', audienceId: 'reader', platform: 'web', trigger: 'Open library',
      steps: ['Open an article'], success: 'Article visible', edgeCases: [] }],
    changedFlowIds: [],
  });
  await put(paths.pages, {
    version: 1, pages: [{ id: 'library', title: 'Library', platform: 'web', route: '/',
      surface: 'product', flowIds: ['read'], states: ['default'] }], changedPageIds: [],
  });
  git('init', '-q');
  function checkpoint() {
    git('add', '.');
    git('commit', '-qm', 'Prototype fixture');
  }
  checkpoint();
  return { cwd, cli, checkpoint };
}

test('the prototype stage publishes three real PNG exports and preserves them on a later incremental run', {
  skip: unavailable,
}, async (t) => {
  const { cwd, cli, checkpoint } = await prototypeFixture(t);
  const result = await executeStage({ stage: 'prototype', cwd, cli: await cli({ icon: design }), run });
  const index = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.deepEqual(index.images.map(({ viewport }) => viewport), ['desktop', 'narrow']);
  assert.equal(index.appIcon.runId, run.id);
  assert.equal(index.appIcon.source, appIconSource);
  assert.deepEqual(result.checkpointPaths, [index.images[0].source, appIconSource]);
  assert.deepEqual(index.appIcon.exports, appIconExports.map(({ path, size }) => ({ path, size })));
  assert.equal(await readFile(join(cwd, appIconSource), 'utf8'), design);

  for (const { path, size } of appIconExports) {
    const png = await readFile(join(cwd, path));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    assert.equal(png[25], 2, 'PNG is RGB without an alpha channel');
    assert.ok(result.artifacts.some((entry) => entry.path === path && entry.kind === 'image'));
  }
  const original = await readFile(join(cwd, appIconAssets.master.path));
  checkpoint();

  const incremental = { ...run, id: 'feature-change', mode: 'incremental' };
  const unchanged = await executeStage({ stage: 'prototype', cwd, cli: await cli({ mode: 'incremental' }), run: incremental });
  assert.deepEqual(unchanged.artifacts.map(({ path }) => path), [paths.prototypeIndex]);
  assert.deepEqual(unchanged.checkpointPaths, []);
  assert.deepEqual(JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8')), index);
  assert.deepEqual(await readFile(join(cwd, appIconAssets.master.path)), original);

  const replacement = svg(background + '<circle cx="512" cy="512" r="280" fill="#ffb900"/>');
  const revised = await executeStage({
    stage: 'prototype', cwd, cli: await cli({ mode: 'incremental', icon: replacement }), run: incremental,
  });
  const updated = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.equal(updated.appIcon.runId, incremental.id);
  assert.deepEqual(updated.images, index.images);
  assert.notDeepEqual(await readFile(join(cwd, appIconAssets.master.path)), original);
  assert.equal(revised.artifacts.filter(({ kind }) => kind === 'image').length, 3);
});

test('the prototype stage rejects missing, transparent and blank app icons before publishing', {
  skip: unavailable,
}, async (t) => {
  const { cwd, cli } = await prototypeFixture(t);
  for (const [icon, error] of [
    [undefined, /Required stage output is missing.*app-icon\/icon.svg/],
    [svg('<circle cx="512" cy="512" r="250" fill="red"/>'), /opaque full-bleed background/],
    [svg(background), /visible mark at favicon size/],
  ]) {
    await assert.rejects(executeStage({ stage: 'prototype', cwd, cli: await cli({ icon }), run }), error);
    assert.equal(existsSync(join(cwd, paths.prototypeIndex)), false);
    assert.equal(existsSync(join(cwd, appIconAssets.master.path)), false);
  }
});

test('v4 prototype replays can use the legacy index without an icon', {
  skip: unavailable,
}, async (t) => {
  const { cwd, cli, checkpoint } = await prototypeFixture(t);
  await writeFile(join(cwd, '.gitignore'), '.appfoundry/prototype/\n');
  checkpoint();
  const result = await executeStage({
    stage: 'prototype', cwd, cli: await cli({ supported: false }), run: { ...run, protocolVersion: 4 },
  });
  assert.equal(result.artifacts.filter(({ kind }) => kind === 'image').length, 2);
  const index = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.equal(Object.hasOwn(index, 'appIcon'), false);
  const commit = await checkpointStage(cwd, 'prototype', [...result.checkpointPaths, ...result.artifacts.map(item => item.path)]);
  assert.match(execFileSync('git', ['show', `${commit}:${index.images[0].source}`], { cwd, encoding: 'utf8' }), /Reading list/);
  const upgraded = await executeStage({
    stage: 'prototype', cwd, run: { ...run, mode: 'incremental' }, cli: await cli({ mode: 'incremental', icon: design }),
  });
  assert.deepEqual(upgraded.checkpointPaths, [appIconSource]);
  assert.ok(upgraded.artifacts.some(item => item.path === appIconAssets.master.path));
});

const logoRun = { ...run, protocolVersion: 6 };
const generatedThreadId = 'a0f5d642-de37-4ea6-8d77-101f2fb14dc9';
const otherThreadId = 'c53043b3-447c-4d46-8d62-96339aa8bb42';
const logoFixtures = {
  transparent: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAV0lEQVR4nO3QQQ0AMAgEQbzUFXIwTjXwIk1nkhNwGwEAAAAwdCp7c9v/BRBAAAEEEEAAAQQQQAABBBBAAAEEEEAAAQQQQAABBBBAAAEEEOCHAAAAAMBzLmjH+GrRUYXRAAAAAElFTkSuQmCC',
  opaque: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAo0lEQVR4nO3QwQmAQBAEwc3lsjIcEz+DkKNA+1HfYeiZmf1z/IDGD2j8gMYPaPyAxg9o/IDGD2j8gMYPaPyAxg9o/IDGD2j8gPZuYN0XVYACFKAABShAAQpQgAIUoAAFKEABClCAAhSgAAUoQAEKUIACFKAABShAAc4H+AB+QOMHNH5A4wc0fkDjBzR+QOMHNH5A4wc0fkDjBzR+QOMHNH6AegB69O0eyNtj5wAAAABJRU5ErkJggg==',
  blank: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAVUlEQVR4nO3QQQ0AMAzEsOMyVoNT5MWwV1XNlkIgCQAAAMCjU3e0cQYYYIABBhhggAEGGGCAAQYYYIABBhhggAEGGGCAAQYYYIABBhjwwQAAAABgnQZiuPwu90b+mAAAAABJRU5ErkJggg==',
};

async function generatedImages(t) {
  const previous = process.env.CODEX_HOME;
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-imagegen-'));
  process.env.CODEX_HOME = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  return async (variant, threadId = generatedThreadId) => {
    const directory = join(home, 'generated_images', threadId);
    const bytes = Buffer.from(logoFixtures[variant], 'base64');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'exec-test-call.png'), bytes);
    return bytes;
  };
}

test('v6 copies the current built-in generation losslessly, uses it in page prototypes and retains it on incremental changes', {
  skip: unavailable,
}, async (t) => {
  const { cwd, cli, checkpoint } = await prototypeFixture(t);
  const generate = await generatedImages(t);
  const original = await generate('transparent');
  await generate('opaque', otherThreadId);
  const result = await executeStage({
    stage: 'prototype', cwd, run: logoRun, cli: await cli({ supported: false, logoRequested: true, threadId: generatedThreadId }),
  });
  const index = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.deepEqual(index.logo, { runId: logoRun.id, path: brandLogoPath, width: 64, height: 64 });
  assert.equal(index.appIcon, undefined);
  assert.deepEqual(await readFile(join(cwd, brandLogoPath)), original);
  assert.ok(result.artifacts.some(({ path, kind }) => path === brandLogoPath && kind === 'image'));
  assert.deepEqual(index.images.map(({ viewport }) => viewport), ['desktop', 'narrow']);
  const { path: screenshot, source } = index.images[0];
  assert.match(await readFile(join(cwd, source), 'utf8'), /src="brand\/logo.png"/);

  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const capture = await readFile(join(cwd, screenshot));
  const rendered = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(40, 40, 1, 1).data];
  }, capture.toString('base64'));
  assert.deepEqual(rendered, [35, 130, 90, 255], 'the screenshot contains the generated logo');

  checkpoint();
  const followup = { ...logoRun, mode: 'incremental', id: 'feature-change' };
  const unchanged = await executeStage({
    stage: 'prototype', cwd, run: followup,
    cli: await cli({ supported: false, mode: 'incremental', logoRequested: false, threadId: otherThreadId }),
  });
  assert.deepEqual(unchanged.artifacts.map(({ path }) => path), [paths.prototypeIndex]);
  assert.deepEqual(JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8')), index);
  assert.deepEqual(await readFile(join(cwd, brandLogoPath)), original);

  // Change only the shared asset, leaving changedPageIds empty. The source HTML stays identical.
  const newLogo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d');
    context.fillStyle = 'blue';
    context.fillRect(8, 8, 48, 48);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await writeFile(join(process.env.CODEX_HOME, 'generated_images', otherThreadId, 'exec-test-call.png'), Buffer.from(newLogo, 'base64'));
  const refreshed = await executeStage({
    stage: 'prototype', cwd, run: followup,
    cli: await cli({ supported: false, mode: 'incremental', logoRequested: true, threadId: otherThreadId }),
  });
  const updated = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  assert.equal(updated.images.length, index.images.length);
  for (const image of updated.images) {
    assert.equal(image.logoRunId, followup.id);
    assert.ok(refreshed.artifacts.some(file => file.path === image.path));
    const bytes = await readFile(join(cwd, image.path));
    const pixel = await page.evaluate(async base64 => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + base64;
      await image.decode();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(40, 40, 1, 1).data];
    }, bytes.toString('base64'));
    assert.deepEqual(pixel, [0, 0, 255, 255]);
  }
});

test('v6 rejects a missing built-in logo, opaque RGBA and a fully transparent PNG', { skip: unavailable }, async (t) => {
  const { cwd, cli } = await prototypeFixture(t);
  const generate = await generatedImages(t);
  for (const [variant, error] of [
    [null, /did not produce a built-in ImageGen PNG/],
    ['opaque', /genuinely transparent background/],
    ['blank', /visible mark/],
  ]) {
    if (variant) await generate(variant);
    await assert.rejects(executeStage({
      stage: 'prototype', cwd, run: logoRun,
      cli: await cli({ supported: false, logoRequested: true, threadId: generatedThreadId }),
    }), error);
    assert.equal(existsSync(join(cwd, brandLogoPath)), false);
    assert.equal(existsSync(join(cwd, paths.prototypeIndex)), false);
  }
});

test('embedBrandLogo replaces relative, SVG and CSS brand logo references without altering other assets', () => {
  const dataUrl = 'data:image/png;base64,AAAA';
  const html = [
    `<img src="${brandLogoReference}" alt="a">`,
    `<img src="./${brandLogoReference}" alt="b">`,
    `<svg><image href="./${brandLogoReference}" /><image xlink:href="${brandLogoReference}" /></svg>`,
    `<style>.a{background:url(${brandLogoReference})}.b{background:url('./${brandLogoReference}')}.c{background:url('other/logo.png')}</style>`,
    '<img src="../brand/logo.png" alt="outside">',
  ].join('\n');
  const embedded = embedBrandLogo(html, dataUrl);
  assert.equal(embedded.split(dataUrl).length - 1, 6);
  assert.match(embedded, /url\('other\/logo\.png'\)/);
  assert.match(embedded, /src="\.\.\/brand\/logo\.png"/);
});
