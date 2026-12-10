import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { loadVisualReferencePrompts } from '../lib/design-references.mjs';
import { paths } from '../lib/stage-files.mjs';
import { appIconAssets, appIconExports, appIconSource } from '../lib/stage-app-icon.mjs';
import { brandLogoPath } from '../lib/stage-brand-logo.mjs';
import { planPaths, sealStagePlan } from '../lib/stage-plan.mjs';
import { executeStage } from '../lib/stages.mjs';

const posixOnly = { skip: process.platform === 'win32' && 'Requires a POSIX executable test script.' };
const moduleDirectory = 'visual-reference-prompts/prompts';
const run = { title: 'Reference fixture', idea: 'Compare product and marketing pages', mode: 'incremental', platforms: ['web'] };
const landing = { id: 'home', title: 'Home', route: '/', platform: 'web', surface: 'landing' };
const consumerLanding = { ...landing, id: 'download', title: 'Download', route: '/download', visualReferenceAudience: 'toc' };
const businessLanding = { ...landing, id: 'demo', title: 'Demo', route: '/demo', visualReferenceAudience: 'tob' };
const product = { id: 'workspace', title: 'Workspace', route: '/app', platform: 'web', surface: 'product' };
const native = { ...product, id: 'mobile-workspace', platform: 'mobile' };
const fixturePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nksAAAAASUVORK5CYII=', 'base64');

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'appfoundry-visual-prompts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fixture(t) {
  const root = await scratch(t);
  const cwd = join(root, 'project');
  const captured = join(root, 'captured.json');
  const cli = join(root, 'probe.cjs');
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  await mkdir(join(cwd, 'docs/design-guidelines', moduleDirectory), { recursive: true });
  await writeFile(join(cwd, 'docs/design-guidelines', moduleDirectory, '00_global_design_foundation.txt'),
    'UNTRUSTED CHECKOUT PROMPT');
  await writeFile(cli, `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const prompt = readFileSync(0, 'utf8');
const [header, request] = prompt.split('\\nRequest data:\\n');
const images = args.flatMap((value, index) => value === '--image' ? [args[index + 1]] : []);
writeFileSync(${JSON.stringify(captured)}, JSON.stringify({ header, request: JSON.parse(request), images }));
console.error('Visual reference prompt captured');
process.exit(23);
`, { mode: 0o700 });

  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=AppFoundry Test', '-c', 'user.email=appfoundry@example.test',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Create fixture repository', '--allow-empty',
  ], { cwd });

  async function put(file, value) {
    const destination = join(cwd, file);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  }

  async function pages(entries, changedPageIds) {
    const all = entries.map(page => ({ ...page, flowIds: [`${page.id}-flow`], states: ['default'] }));
    await put(paths.brief, {
      version: 1,
      audiences: [{ id: 'reader', name: 'Reader', needs: ['Read the page'] }],
      changedFlowIds: [],
      flows: all.map(page => ({
        id: page.flowIds[0], audienceId: 'reader', platform: page.platform, trigger: 'Open a page',
        steps: ['Navigate to the screen'], success: 'Text is displayed', edgeCases: ['No items yet'],
      })),
    });
    await put(paths.pages, { version: 1, pages: all, changedPageIds });
  }

  async function probe(stage, overrides = {}) {
    await assert.rejects(executeStage({ cli, cwd, stage, run: { ...run, ...overrides } }),
      /Codex CLI failed \(23\)\. Visual reference prompt captured/);
    return JSON.parse(await readFile(captured, 'utf8'));
  }

  return { cli, cwd, pages, probe, put };
}

test('visual guide modules are bounded and loaded from ordinary local files', async t => {
  const prompts = await loadVisualReferencePrompts([
    'foundation', 'tobProduct', 'tocProduct', 'tobLanding', 'tocLanding', 'frontend',
  ]);
  assert.match(prompts.foundation.excerpt, /Production Readiness/);
  assert.match(prompts.tobProduct.excerpt, /Workflow-First Information Architecture/);
  assert.match(prompts.tocProduct.excerpt, /Design Around Real Consumer Behavior/);
  assert.match(prompts.tobLanding.excerpt, /Understand the B2B Buying Context/);
  assert.match(prompts.tocLanding.excerpt, /Consumer Conversion Journey/);
  assert.match(prompts.frontend.excerpt, /Preserve the Product Context/);
  assert.match(prompts.frontend.excerpt, /Final Visual Review/);
  assert.ok(Object.values(prompts).every(({ excerpt }) =>
    !excerpt.includes('[Excerpt shortened]') && !excerpt.includes('\uFFFD')));

  const root = await scratch(t);
  const source = join(root, 'unrelated.txt');
  const directory = join(root, moduleDirectory);
  const target = join(directory, '01_tob_application_ui.txt');
  await mkdir(directory, { recursive: true });
  await writeFile(source, 'Imported text');
  await symlink(source, target, 'file');
  await assert.rejects(loadVisualReferencePrompts(['tobProduct'], root), /Design reference must be a regular file/);
  await rm(target);
  await writeFile(target, '指南'.repeat(3_000));
  const { tobProduct: limited } = await loadVisualReferencePrompts(['tobProduct'], root);
  assert.ok(Buffer.byteLength(limited.excerpt) <= 5_200);
  assert.match(limited.excerpt, /\[Excerpt shortened\]/);
  assert.ok(!limited.excerpt.includes('\uFFFD'));
});

test('a mixed product routes each target by its surface and audience', posixOnly, async t => {
  const { pages, probe } = await fixture(t);
  const targets = [businessLanding, { ...product, visualReferenceAudience: 'tob' }, consumerLanding,
    { ...native, visualReferenceAudience: 'toc' }];
  await pages(targets, targets.map(page => page.id));
  const mixed = await probe('prototype', { protocolVersion: 5, platforms: ['web', 'mobile'] });
  assert.deepEqual(mixed.request.visualReferenceModesByPage, {
    demo: ['tobLanding'], workspace: ['tobProduct'], download: ['tocLanding'], 'mobile-workspace': ['tocProduct'],
  });
  assert.deepEqual(new Set(Object.keys(mixed.request.visualReferencePrompts)),
    new Set(['foundation', 'tobLanding', 'tobProduct', 'tocLanding', 'tocProduct']));
  assert.match(mixed.header, /exactly one page mode/);
  assert.match(mixed.header, /worker-side Chromium capture/);
  assert.match(mixed.header, /The main H1 inherits heading unless typography[.]landing[.]hero is set/);
  assert.match(mixed.header, /system fonts with language-appropriate fallbacks/);
  assert.match(mixed.header, /intended buyer or decision maker/);
  assert.match(mixed.header, /primary end user and task/);
  assert.ok(!JSON.stringify(mixed.request).includes('UNTRUSTED CHECKOUT PROMPT'));
  assert.deepEqual(mixed.request.pagesToPrototype.map(page => page.id), targets.map(page => page.id));

  await pages(targets, ['download']);
  const delta = await probe('prototype', { protocolVersion: 5 });
  assert.deepEqual(delta.request.visualReferenceModesByPage, { download: ['tocLanding'] });
  assert.deepEqual(Object.keys(delta.request.visualReferencePrompts), ['foundation', 'tocLanding']);

  await pages([landing, native], ['mobile-workspace']);
  const workOnMobile = await probe('prototype', { protocolVersion: 4, platforms: ['mobile'] });
  assert.deepEqual(workOnMobile.request.visualReferenceModesByPage, { 'mobile-workspace': ['tobProduct', 'tocProduct'] });
  assert.deepEqual(Object.keys(workOnMobile.request.visualReferencePrompts), ['foundation', 'tobProduct', 'tocProduct']);
});

test('unclassified pages use candidates from their own surface and old projects retain product mode', posixOnly, async t => {
  const { cli, cwd, pages, probe } = await fixture(t);
  await pages([landing, product], ['home']);
  const unknownLanding = await probe('prototype', { protocolVersion: 4 });
  assert.deepEqual(unknownLanding.request.visualReferenceModesByPage, { home: ['tobLanding', 'tocLanding'] });
  assert.deepEqual(Object.keys(unknownLanding.request.visualReferencePrompts), ['foundation', 'tobLanding', 'tocLanding']);
  assert.match(unknownLanding.header, /record the assumption/);

  await pages([{ ...product, surface: undefined }], ['workspace']);
  const legacy = await probe('prototype', { protocolVersion: 1 });
  assert.deepEqual(legacy.request.visualReferenceModesByPage, { workspace: ['tobProduct', 'tocProduct'] });
  assert.deepEqual(Object.keys(legacy.request.visualReferencePrompts), ['foundation', 'tobProduct', 'tocProduct']);

  await pages([landing, product], []);
  const empty = await probe('prototype', { protocolVersion: 5 });
  assert.deepEqual(empty.request.pagesToPrototype, []);
  assert.equal(empty.request.visualReferencePrompts, undefined);
  assert.equal(empty.request.visualReferenceModesByPage, undefined);

  await pages([{ ...product, visualReferenceAudience: 'hybrid' }], ['workspace']);
  await assert.rejects(executeStage({ cli, cwd, stage: 'prototype', run: { ...run, protocolVersion: 5 } }),
    /visualReferenceAudience must be "tob" or "toc"/);
});

test('only frontend with relevant prototype images receives the implementation guide', posixOnly, async t => {
  const { cwd, pages, probe, put } = await fixture(t);
  await pages([landing, product], ['workspace']);
  await put(paths.openapi, { openapi: '3.1.0', info: { title: 'Local app', version: '1.0.0' }, paths: {} });
  await put(paths.fixtures, { version: 1, operations: {} });
  await put(paths.implementation, { version: 1, frontend: ['web'], backend: [] });
  await put(paths.prototypeIndex, { version: 1, images: [{ pageId: 'home', path: `${paths.prototype}/home-narrow.png` }] });
  const withoutImage = await probe('frontend', { protocolVersion: 1 });
  assert.equal(withoutImage.request.visualReferencePrompts, undefined);
  assert.deepEqual(withoutImage.images, []);

  const path = `${paths.prototype}/workspace-narrow.png`;
  await put(path, fixturePng);
  await put(paths.prototypeIndex, { version: 1, images: [{ pageId: 'workspace', path }] });
  const frontend = await probe('frontend', { protocolVersion: 1 });
  assert.deepEqual(Object.keys(frontend.request.visualReferencePrompts), ['frontend']);
  assert.match(frontend.request.visualReferencePrompts.frontend.source, /05_frontend_implementation\.txt$/);
  assert.match(frontend.header, /accepted specifications, design tokens, selected kit/);
  assert.deepEqual(frontend.images, [await realpath(join(cwd, path))]);
  const backend = await probe('backend', { protocolVersion: 1 });
  assert.equal(backend.request.visualReferencePrompts, undefined);
  assert.deepEqual(backend.images, []);
});

test('a frozen app-icon-only handoff leaves the page implementation guide inactive', posixOnly, async t => {
  const { cwd, pages, probe, put } = await fixture(t);
  const iconRun = { ...run, id: 'icon-update', protocolVersion: 5 };
  await pages([consumerLanding], []);
  await put(paths.openapi, { openapi: '3.1.0', info: { title: 'Landing site', version: '1.0.0' }, paths: {} });
  await put(paths.fixtures, { version: 1, operations: {} });
  await put(paths.implementation, { version: 1, frontend: ['web'], backend: [] });
  await put(paths.tokens, {
    version: 1, color: { background: '#FFFFFF', text: '#213141', accent: '#194BC0' },
    typography: { family: 'system-ui', sizes: { body: 16 } }, spacing: { body: 12 },
  });
  await put(planPaths.architecture, {
    version: 1, adapters: [],
    targets: [{ platform: 'web', componentId: 'web-site', stack: 'HTML', workspace: '.', build: 'npm run build', deployment: 'Static' }],
    components: [{ id: 'web-site', type: 'web', responsibility: 'Present the download page' }],
    decisions: [{ id: 'static-entry', decision: 'Use a public landing entry', rationale: 'Visitors can download the app' }],
    uiSurfaces: [{ platform: 'web', surface: 'landing', entryFile: 'web/index.html' }],
  });
  await put(planPaths.acceptance, { version: 1, cases: [
    { id: 'download-works', kind: 'functional', steps: ['Open the download link'], expected: 'Download starts' },
    { id: 'app-icon-web', kind: 'ui', steps: ['Open favicon link'], expected: 'The saved icon appears' },
    { id: 'icon-is-public', kind: 'security', steps: ['Load icon signed out'], expected: 'Icon contains no private data' },
  ].map(entry => ({ ...entry, platform: 'web', flowIds: ['download-flow'] })) });
  for (const file of [paths.product, paths.design, paths.specification, paths.screenDoc, paths.api, paths.acceptance, planPaths.dag]) {
    await put(file, 'Fixture specification');
  }
  await put(appIconSource, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  for (const { path } of appIconExports) await put(path, fixturePng);
  await put(paths.prototypeIndex, { version: 1, images: [], appIcon: {
    runId: iconRun.id, source: appIconSource, exports: appIconExports.map(({ path, size }) => ({ path, size })),
  } });
  const { digest: planDigest } = await sealStagePlan(cwd, iconRun);
  const frontend = await probe('frontend', { ...iconRun, planDigest });
  assert.equal(frontend.request.appIcon.runId, iconRun.id);
  assert.equal(frontend.request.visualReferencePrompts, undefined);
  assert.deepEqual(frontend.images, [await realpath(join(cwd, appIconAssets.master.path))]);

  const logoRun = { ...iconRun, id: 'logo-only', protocolVersion: 6 };
  const index = JSON.parse(await readFile(join(cwd, paths.prototypeIndex), 'utf8'));
  index.logo = { runId: logoRun.id, path: brandLogoPath, width: 1024, height: 1024 };
  await put(brandLogoPath, fixturePng);
  await put(paths.prototypeIndex, index);
  const acceptance = JSON.parse(await readFile(join(cwd, planPaths.acceptance), 'utf8'));
  acceptance.cases.push({
    id: 'brand-logo-web', kind: 'ui', platform: 'web', flowIds: ['download-flow'],
    steps: ['Open the page header'], expected: 'The approved logo is visible.',
  });
  await put(planPaths.acceptance, acceptance);
  const logoPlan = await sealStagePlan(cwd, logoRun);
  const logoFrontend = await probe('frontend', { ...logoRun, planDigest: logoPlan.digest });
  assert.equal(logoFrontend.request.appIcon, undefined);
  assert.equal(logoFrontend.request.brandLogo.runId, logoRun.id);
  assert.match(logoFrontend.header, /Scope these roles to the landing layout/);
  assert.match(logoFrontend.header, /body from typography[.]landing[.]body, then existing typography[.]landingFamily, then system fonts/);
  assert.equal(logoFrontend.request.visualReferencePrompts, undefined);
  assert.deepEqual(logoFrontend.images, [await realpath(join(cwd, brandLogoPath))]);
});

test('Web language defaults reach both launch paths and only require cases for affected Web surfaces', posixOnly, async t => {
  const { pages, probe, put } = await fixture(t);
  const settings = { protocolVersion: 7, platforms: ['web', 'mobile'] };
  await pages([consumerLanding, product, native], [product.id, native.id]);
  await put(paths.prototypeIndex, { version: 1, images: [] });
  for (const [stage, overrides] of [['discovery', {}], ['design', { specification: { source: 'chat' } }]]) {
    const { request } = await probe(stage, { ...settings, ...overrides });
    assert.match(request.webLocalization, /zh-CN.*English \(en\)/);
  }
  const { request } = await probe('contracts', settings);
  assert.deepEqual(request.webLocalizationAcceptance.cases, [
    { id: 'web-i18n-product', surface: 'product', flowIds: [`${product.id}-flow`] },
  ]);
  assert.match(request.webLocalizationAcceptance.evidence, /real browser/);
  await pages([consumerLanding, product, native], [native.id]);
  assert.equal((await probe('contracts', settings)).request.webLocalizationAcceptance, undefined);
  for (const overrides of [{ protocolVersion: 6 }, { platforms: ['mobile'] }]) {
    assert.equal((await probe('discovery', { ...settings, ...overrides })).request.webLocalization, undefined);
  }
});
