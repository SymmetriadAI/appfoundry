import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appIconAssets, appIconExports, appIconSource } from '../lib/stage-app-icon.mjs';
import { brandLogoPath } from '../lib/stage-brand-logo.mjs';
import { caseCheckKinds, planPaths, sealStagePlan, validateStagePlan, verifyFreeze } from '../lib/stage-plan.mjs';
import { loadChecks } from '../lib/stage-checks.mjs';
import { contentDigest } from '../lib/assurance.mjs';

const newRun = { id: 'plan-test', protocolVersion: 2, mode: 'new', platforms: ['web'] };
const criteria = {
  version: 1,
  cases: [{
    id: 'opens-saved-article',
    platform: 'web',
    flowIds: ['open-library'],
    kind: 'functional',
    steps: ['Select the article from the library.'],
    expected: 'The reader opens and displays the article heading.',
  }, {
    id: 'focus-is-visible',
    platform: 'web',
    flowIds: ['open-library'],
    kind: 'ui',
    steps: ['Tab to the library entry.'],
    expected: 'The library entry visibly indicates keyboard focus.',
  }, {
    id: 'library-stays-local',
    platform: 'web',
    flowIds: ['open-library'],
    kind: 'security',
    steps: ['Monitor outbound requests and open a private saved article.'],
    expected: 'No request includes the private article content.',
  }],
};

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-plan-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  async function put(path, value) {
    const file = join(cwd, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  for (const name of ['PRODUCT', 'DESIGN', 'DESIGN-GUIDELINES', 'SCREENS', 'INTERFACES', 'ACCEPTANCE']) {
    await put(`.appfoundry/${name}.md`, `# ${name}\n`);
  }
  await put('.appfoundry/brief.json', {
    version: 1,
    audiences: [{ id: 'reader', name: 'Reader', needs: ['Open a saved article'] }],
    flows: [{
      id: 'open-library', platform: 'web', audienceId: 'reader',
      trigger: 'Open library', steps: ['Select saved article'], success: 'Article is visible', edgeCases: ['Empty library'],
    }],
  });
  await put('.appfoundry/design-tokens.json', {
    version: 1, color: { background: '#FFFFFF', text: '#212121', accent: '#214BA8' },
    typography: { family: 'system-ui', sizes: { body: 16 } }, spacing: { body: 12 },
  });
  await put('.appfoundry/pages.json', {
    version: 1, pages: [{
      id: 'library', title: 'Library', route: '/', platform: 'web', flowIds: ['open-library'], states: ['default'],
    }],
  });
  await put('.appfoundry/prototype/images.json', {
    version: 1, images: [{ source: '.appfoundry/prototype/library.html', path: '.appfoundry/prototype/library-desktop.png' }],
  });
  await put('.appfoundry/prototype/library.html', '<html lang="en"><title>Library</title></html>');
  await put('.appfoundry/prototype/library-desktop.png', Buffer.from('89504e470d0a1a0a', 'hex').toString('base64'));
  await put('.appfoundry/openapi.json', { openapi: '3.1.0', info: { title: 'Library', version: '1.0.0' }, paths: {} });
  await put('.appfoundry/fixtures.json', { version: 1, operations: {} });
  await put('.appfoundry/implementation.json', { version: 1, frontend: ['app'], backend: [] });
  await put(planPaths.dag, { version: 1, tasks: [{ id: 'contracts' }, { id: 'frontend', needs: ['contracts'] }] });
  await put(planPaths.architecture, {
    version: 1,
    targets: [{ platform: 'web', componentId: 'reader', stack: 'Next.js', workspace: '.', build: 'npm run build', deployment: 'Vercel preview' }],
    components: [{ id: 'reader', type: 'web', responsibility: 'Display the library and reader' }],
    adapters: [],
    decisions: [{ id: 'local-library', decision: 'Client-owned library', rationale: 'Private list for a single device' }],
  });
  await put(planPaths.acceptance, criteria);

  const manifest = {
    version: 1, install: [{ cwd: '.', manager: 'npm' }],
    checks: [
      { id: 'types', kind: 'typecheck', cwd: '.', script: 'typecheck' },
      { id: 'build', kind: 'build', cwd: '.', script: 'build' },
      {
        id: 'browser', kind: 'web-e2e', cwd: '.', script: 'browser',
        flowIds: ['open-library'], testFiles: ['reader.spec.mjs'], caseIds: criteria.cases.map(({ id }) => id),
      },
    ],
  };
  await put('.appfoundry/checks.json', manifest);
  await put('package.json', { scripts: { typecheck: 'tsc --noEmit', build: 'next build', browser: 'playwright test' } });
  await put('package-lock.json', { lockfileVersion: 3, packages: {} });
  await put('reader.spec.mjs', [
    "test('opens-saved-article', async ({page}) => await expect(page.getByRole('heading')).toBeVisible());",
    "test('focus-is-visible', async ({page}) => await expect(page.getByRole('link')).toBeFocused());",
    "test('library-stays-local', async ({page}) => {",
    "  const payloads = [];",
    "  page.on('request', (request) => payloads.push(request.postData() ?? ''));",
    "  await page.getByRole('link', {name: 'Private article'}).click();",
    "  await expect(page.getByRole('heading', {name: 'Private article'})).toBeVisible();",
    "  expect(payloads.join(' ')).not.toContain('Private article body');",
    "});",
  ].join('\n'));
  return { cwd, put, manifest };
}

test('phase v2 seals architecture, acceptance, prototypes and task DAG against the trusted run state', async (t) => {
  const { cwd, put } = await fixture(t);
  const approved = await sealStagePlan(cwd, newRun);
  const run = { ...newRun, planDigest: approved.digest };
  await verifyFreeze(cwd, run);
  await verifyFreeze(cwd, run, { checks: true });

  await put('.appfoundry/INTERFACES.md', 'Silently replaced interface');
  await assert.rejects(verifyFreeze(cwd, run), /Frozen specification changed.*INTERFACES/);

  const freeze = JSON.parse(await readFile(join(cwd, planPaths.freeze), 'utf8'));
  delete freeze.files['.appfoundry/INTERFACES.md'];
  await put(planPaths.freeze, freeze);
  await assert.rejects(verifyFreeze(cwd, run), /manifest changed/);
});

test('new landing evidence needs full desktop, tablet and phone captures in both locales', async t => {
  const { cwd, put, manifest } = await fixture(t);
  execFileSync('git', ['init', '-q', cwd]);
  const run = { ...newRun, protocolVersion: 8 };
  const catalog = JSON.parse(await readFile(join(cwd, '.appfoundry/pages.json'), 'utf8'));
  Object.assign(catalog.pages[0], { surface: 'landing', layoutArchetype: 'editorial-landing', primaryAction: null,
    primaryFocalPoint: 'Library title', hierarchy: { p0: ['Title'], p1: [], p2: [] },
    transitions: [{ pattern: 'none', reason: 'One route' }], sectionChoreography: [{ section: 'hero', pattern: 'none', reason: 'Static' }] });
  await put('.appfoundry/pages.json', catalog);
  await put(planPaths.acceptance, { version: 1, cases: [{ ...criteria.cases[1], landing: { pageId: 'library' } }] });
  await put('package.json', { scripts: { typecheck: 'tsc --noEmit', build: 'next build', browser: 'playwright test', lint: 'eslint .' } });
  await put('eslint.config.mjs', 'export default [{ rules: { "no-debugger": "error" } }]');
  manifest.checks.push({ id: 'lint', kind: 'lint', script: 'lint', cwd: '.', ruleFiles: ['eslint.config.mjs'] });
  const outputs = ['zh', 'en'].flatMap(locale => ['desktop', 'narrow', 'tablet'].map(viewport => ({
    pageId: 'library', locale, viewport, fullPage: true, path: `test-results/appfoundry/library-${locale}-${viewport}.png`,
  })));
  const browser = manifest.checks.find(check => check.kind === 'web-e2e');
  browser.visualSnapshots = outputs.slice(0, -1);
  await put('.appfoundry/checks.json', manifest);
  await assert.rejects(loadChecks(cwd, run), /library \/ en \/ tablet/);
  browser.visualSnapshots = outputs;
  outputs[0].fullPage = false;
  await put('.appfoundry/checks.json', manifest);
  await assert.rejects(loadChecks(cwd, run), /full landing page/);
  outputs[0].fullPage = true;
  await put('.appfoundry/checks.json', manifest);
  await loadChecks(cwd, run);
});

test('a product regression can add full-page evidence without replacing a viewport screenshot', async t => {
  const { cwd, put, manifest } = await fixture(t);
  execFileSync('git', ['init', '-q', cwd]);
  const run = { ...newRun, protocolVersion: 12 };
  const catalog = JSON.parse(await readFile(join(cwd, '.appfoundry/pages.json'), 'utf8'));
  Object.assign(catalog.pages[0], { surface: 'product', primaryAction: null });
  await put('.appfoundry/pages.json', catalog);
  await put('package.json', { scripts: { typecheck: 'tsc --noEmit', build: 'next build', browser: 'playwright test', lint: 'eslint .' } });
  await put('eslint.config.mjs', 'export default [{ rules: { "no-debugger": "error" } }]');
  manifest.checks.push({ id: 'lint', kind: 'lint', script: 'lint', cwd: '.', ruleFiles: ['eslint.config.mjs'] });
  const browser = manifest.checks.find(check => check.kind === 'web-e2e');
  browser.visualSnapshots = ['zh', 'en'].flatMap(locale => ['desktop', 'narrow'].map(viewport => ({
    pageId: 'library', locale, viewport, path: `test-results/appfoundry/library-${locale}-${viewport}.png`,
  })));
  const first = browser.visualSnapshots[0];
  const longer = { ...first, fullPage: true, path: 'test-results/appfoundry/library-long.png' };
  const extra = { ...browser, id: 'extra', visualSnapshots: [longer] };
  manifest.checks.push(extra);
  const validate = async () => {
    await put('.appfoundry/checks.json', manifest);
    return loadChecks(cwd, run);
  };
  await validate();
  longer.fullPage = false;
  await assert.rejects(validate(), /duplicate visual snapshot/);
  longer.fullPage = true;
  extra.visualSnapshots.push({ ...longer, path: 'test-results/appfoundry/second-long.png' });
  await assert.rejects(validate(), /duplicate visual snapshot/);
  extra.visualSnapshots.pop();
  longer.path = first.path;
  await assert.rejects(validate(), /duplicate visual snapshot/);
});

test('backend assertions for page operations still require a matching platform test', () => {
  const brief = { flows: [{ features: [{ id: 'form', page: {} }, { id: 'store' }] }] };
  const item = { platform: 'web', kind: 'functional', flowIds: ['save'], layer: 'backend' };
  assert.deepEqual(caseCheckKinds(brief, { cases: [
    { ...item, id: 'write-retry', featureIds: ['form', 'store'] },
    { ...item, id: 'mobile-save', featureIds: ['form'], platform: 'mobile' },
    { ...item, id: 'persist', featureIds: ['store'] },
    { ...item, id: 'privacy', kind: 'security', flowIds: [] },
  ] }), {
    'write-retry': ['web-e2e'], 'mobile-save': ['native-e2e'], persist: ['web-e2e', 'backend'], privacy: ['backend'],
  });
});

test('phase v2 checks case-to-test mapping and requires a functional case per flow', async (t) => {
  const { cwd, put, manifest } = await fixture(t);
  const plan = await sealStagePlan(cwd, newRun);
  const run = { ...newRun, planDigest: plan.digest };
  await put('reader.spec.mjs', "test('never-opens-saved-article-when-missing', () => {});\n");
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /must appear by ID/);

  delete manifest.checks[2].caseIds;
  await put('.appfoundry/checks.json', manifest);
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /no executable test mapping/);

  await put(planPaths.acceptance, { version: 1, cases: [{ ...criteria.cases[0], kind: 'ui' }] });
  await assert.rejects(validateStagePlan(cwd, newRun), /Missing functional acceptance for flow open-library/);
});

test('the selected platform requires both UI and defensive security cases', async (t) => {
  const { cwd, put } = await fixture(t);
  for (const kind of ['ui', 'security']) {
    await put(planPaths.acceptance, { version: 1, cases: criteria.cases.filter((entry) => entry.kind !== kind) });
    await assert.rejects(validateStagePlan(cwd, newRun), new RegExp(`Missing ${kind} acceptance on web`));
  }
});

test('existing runs do not require v2 files or digest', async () => {
  const run = { id: 'old-run' };
  assert.equal(await validateStagePlan('/not/a/worktree', run), null);
  assert.equal(await sealStagePlan('/not/a/worktree', run), null);
  await verifyFreeze('/not/a/worktree', run, { checks: true });
});

test('v3 validates the frozen plan while enforcing the new lint check', async (t) => {
  const { cwd, put, manifest } = await fixture(t);
  const run = { ...newRun, protocolVersion: 3 };
  const { digest: planDigest } = await sealStagePlan(cwd, run);
  const approved = { ...run, planDigest };
  await verifyFreeze(cwd, approved);
  await assert.rejects(verifyFreeze(cwd, approved, { checks: true }), /Missing required check: lint/);

  manifest.checks.push({
    id: 'lint', kind: 'lint', cwd: '.', script: 'lint', ruleFiles: ['eslint.config.mjs'],
  });
  await put('.appfoundry/checks.json', manifest);
  await put('eslint.config.mjs', 'export default [{ rules: { "no-debugger": "error" } }];');
  await put('package.json', {
    scripts: {
      typecheck: 'tsc --noEmit', build: 'next build', browser: 'playwright test', lint: 'eslint . --max-warnings 0',
    },
  });
  await verifyFreeze(cwd, approved, { checks: true });
  await put('.appfoundry/INTERFACES.md', '# Replaced contract');
  await assert.rejects(verifyFreeze(cwd, approved, { checks: true }), /Frozen specification changed.*INTERFACES/);
});

test('v4 freezes an explicit landing-only architecture without requiring a product library', async (t) => {
  const { cwd, put } = await fixture(t);
  const run = { ...newRun, protocolVersion: 4 };
  await assert.rejects(validateStagePlan(cwd, run), /surface/i);

  const pagesFile = '.appfoundry/pages.json';
  const pages = JSON.parse(await readFile(join(cwd, pagesFile), 'utf8'));
  pages.pages[0].surface = 'landing';
  await put(pagesFile, pages);
  await assert.rejects(validateStagePlan(cwd, run), /uiSurfaces/i);

  const architecture = JSON.parse(await readFile(join(cwd, planPaths.architecture), 'utf8'));
  const landing = { platform: 'web', surface: 'landing', entryFile: 'app/page.tsx' };
  architecture.uiSurfaces = [landing];
  await put(planPaths.architecture, architecture);
  const plan = await sealStagePlan(cwd, run);
  assert.deepEqual(plan.architecture.uiSurfaces, [landing]);
  await verifyFreeze(cwd, { ...run, planDigest: plan.digest });
});

test('contract repair receives acceptance, ownership and duplicate surface errors together', async t => {
  const { cwd, put } = await fixture(t);
  const read = async path => JSON.parse(await readFile(join(cwd, path), 'utf8'));
  const catalog = await read('.appfoundry/pages.json');
  catalog.pages[0].surface = 'landing';
  await put('.appfoundry/pages.json', catalog);
  const entry = { platform: 'web', surface: 'landing', entryFile: 'app/index.jsx' };
  await put(planPaths.architecture, { ...await read(planPaths.architecture), uiSurfaces: [entry, entry] });
  await put(planPaths.acceptance, { version: 0 });
  await put('.appfoundry/implementation.json', { version: 1, frontend: ['app'], backend: ['app/api'] });
  await assert.rejects(sealStagePlan(cwd, { ...newRun, protocolVersion: 4 }), error => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.message, /acceptance.json must have version 1/);
    assert.match(error.message, /Duplicate UI surface web:landing/);
    assert.match(error.message, /overlap at app/);
    return true;
  });
  await assert.rejects(read(planPaths.freeze), { code: 'ENOENT' });
});

test('chosen app icons and logos require acceptance and freeze their exports', async (t) => {
  const { cwd, put } = await fixture(t);
  const iconRun = { ...newRun, protocolVersion: 5 };
  const pagesPath = '.appfoundry/pages.json';
  const pages = JSON.parse(await readFile(join(cwd, pagesPath), 'utf8'));
  pages.pages[0].surface = 'landing';
  await put(pagesPath, pages);
  const architecture = JSON.parse(await readFile(join(cwd, planPaths.architecture), 'utf8'));
  architecture.uiSurfaces = [{ platform: 'web', surface: 'landing', entryFile: 'app/page.tsx' }];
  await put(planPaths.architecture, architecture);
  await sealStagePlan(cwd, iconRun);
  const indexPath = '.appfoundry/prototype/images.json';
  const index = JSON.parse(await readFile(join(cwd, indexPath), 'utf8'));
  index.appIcon = { runId: iconRun.id, source: appIconSource,
    exports: appIconExports.map(({ path, size }) => ({ path, size })) };
  await put(indexPath, index);
  await assert.rejects(sealStagePlan(cwd, iconRun), /Missing application icon acceptance on web/);
  const iconCase = { ...criteria.cases[1], id: 'app-icon-web', steps: ['Load the deployed icon links'],
    expected: 'Browser receives the approved image bytes.' };
  await put(planPaths.acceptance, { version: 1, cases: [...criteria.cases, iconCase] });
  await put(appIconSource, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  for (const { path } of appIconExports) await put(path, 'approved icon bytes');
  const approvedIcon = { ...iconRun, planDigest: (await sealStagePlan(cwd, iconRun)).digest };
  await verifyFreeze(cwd, approvedIcon);
  await put(appIconAssets.favicon.path, 'silently replaced icon');
  await assert.rejects(verifyFreeze(cwd, approvedIcon), /Frozen specification changed.*favicon-32.png/);

  const logoRun = { ...newRun, id: 'logo-test', protocolVersion: 6 };
  await sealStagePlan(cwd, logoRun);
  index.logo = { runId: logoRun.id, path: brandLogoPath, width: 1024, height: 1024 };
  await put(indexPath, index);
  await assert.rejects(sealStagePlan(cwd, logoRun), /Missing brand logo acceptance on web/);
  const logoCase = { ...criteria.cases[1], id: 'brand-logo-web', steps: ['Open the deployed brand surface'],
    expected: 'The actual page displays the approved transparent logo.' };
  await put(planPaths.acceptance, { version: 1, cases: [...criteria.cases, logoCase] });
  await put(brandLogoPath, 'approved logo bytes');
  const approvedLogo = { ...logoRun, planDigest: (await sealStagePlan(cwd, logoRun)).digest };
  await verifyFreeze(cwd, approvedLogo);
  await put(brandLogoPath, 'silently replaced logo');
  await assert.rejects(verifyFreeze(cwd, approvedLogo), /Frozen specification changed.*brand\/logo.png/);
});

test('v7 freezes a browser language case on each generated Web surface and requires executable coverage', async t => {
  const { cwd, put, manifest } = await fixture(t);
  const read = async path => JSON.parse(await readFile(join(cwd, path), 'utf8'));
  const run = { ...newRun, protocolVersion: 7 };
  const catalog = await read('.appfoundry/pages.json');
  catalog.pages[0].surface = 'product';
  catalog.pages.push({ ...catalog.pages[0], id: 'welcome', route: '/welcome', surface: 'landing' });
  await put('.appfoundry/pages.json', catalog);
  const architecture = await read(planPaths.architecture);
  architecture.uiSurfaces = [
    { platform: 'web', surface: 'product', entryFile: 'app/library.tsx', componentLibrary: {
      name: 'shadcn/ui', source: 'shadcn', module: '@/ui/button', usageFile: 'app/library.tsx', componentFile: 'ui/button.tsx',
    } },
    { platform: 'web', surface: 'landing', entryFile: 'app/welcome.tsx' },
  ];
  await put(planPaths.architecture, architecture);
  await put('.appfoundry/prototype/images.json', { version: 1, images: [], logo: {
    runId: run.id, path: brandLogoPath, width: 100, height: 100,
  } });
  await put(brandLogoPath, 'fixture logo');
  const cases = [...criteria.cases, { ...criteria.cases[1], id: 'brand-logo-web' }];
  const writeCases = () => put(planPaths.acceptance, { version: 1, cases });
  await writeCases();
  await assert.rejects(sealStagePlan(cwd, run), /web-i18n-product/);
  cases.push({ ...criteria.cases[1], id: 'web-i18n-product' });
  await writeCases();
  await assert.rejects(sealStagePlan(cwd, run), /web-i18n-landing/);
  cases.push({ ...criteria.cases[1], id: 'web-i18n-landing', kind: 'functional' });
  await writeCases();
  await assert.rejects(sealStagePlan(cwd, run), /web-i18n-landing/);
  cases.at(-1).kind = 'ui';
  await writeCases();
  const { digest: planDigest } = await sealStagePlan(cwd, run);
  await put('eslint.config.mjs', 'export default [{rules: {"no-debugger": "error"}}]');
  await put('package.json', { scripts: { typecheck: 'tsc --noEmit', build: 'next build', browser: 'playwright test', lint: 'eslint .' } });
  manifest.checks.push({ id: 'lint', kind: 'lint', cwd: '.', script: 'lint', ruleFiles: ['eslint.config.mjs'] });
  const browser = manifest.checks.find(check => check.kind === 'web-e2e');
  browser.caseIds = cases.filter(entry => entry.id !== 'web-i18n-product').map(entry => entry.id);
  const source = await readFile(join(cwd, 'reader.spec.mjs'), 'utf8');
  const browserSource = source + `
test('brand-logo-web', async ({page}) => {
  await page.goto('/');
  await expect(page.getByRole('img', {name: 'Library'})).toBeVisible();
});
test('web-i18n-landing', async ({page}) => {
  await page.goto('/welcome');
  await page.getByRole('button', {name: '中文'}).click();
  await expect(page.getByRole('heading', {name: '欢迎'})).toBeVisible();
});`;
  await put('reader.spec.mjs', browserSource);
  await put('.appfoundry/checks.json', manifest);
  await assert.rejects(verifyFreeze(cwd, { ...run, planDigest }, { checks: true }), /web-i18n-product has no executable test mapping/);
  browser.caseIds.push('web-i18n-product');
  await put('.appfoundry/checks.json', manifest);
  await assert.rejects(verifyFreeze(cwd, { ...run, planDigest }, { checks: true }), /web-i18n-product must appear by ID/);
  await put('reader.spec.mjs', browserSource + `
test('web-i18n-product', async ({page}) => {
  await page.goto('/');
  await page.getByRole('button', {name: 'English'}).click();
  await expect(page.getByRole('heading', {name: 'Library'})).toBeVisible();
});`);
  await verifyFreeze(cwd, { ...run, planDigest }, { checks: true });
});

test('standard feature plan ties the declared route, states, operation and tests to immutable evidence', async t => {
  const { cwd, put } = await fixture(t);
  const brief = JSON.parse(await readFile(join(cwd, '.appfoundry/brief.json')));
  const feature = {
    id: 'read-article', kind: 'view', title: 'Read', needs: [1], steps: [1], edges: [1],
    page: { id: 'library', route: '/', states: ['default', 'empty'] }, expected: 'Article is visible',
    decisions: { empty: { source: 'confirmed', value: 'Show an empty library' },
      failure: { source: 'default', value: 'Allow retry' } },
  };
  brief.flows[0].features = [feature];
  brief.version = 2;
  await put('.appfoundry/brief.json', brief);
  const plan = structuredClone(criteria);
  plan.cases[0].featureIds = [feature.id];
  await put(planPaths.acceptance, plan);
  await assert.rejects(sealStagePlan(cwd, newRun), /empty/);
  const pages = JSON.parse(await readFile(join(cwd, '.appfoundry/pages.json')));
  pages.pages[0].states.push('empty');
  await put('.appfoundry/pages.json', pages);
  feature.operationId = 'load-article';
  await put('.appfoundry/brief.json', brief);
  await assert.rejects(sealStagePlan(cwd, newRun), /load-article/);
  delete feature.operationId;
  await put('.appfoundry/brief.json', brief);
  await put(planPaths.acceptance, criteria);
  await assert.rejects(sealStagePlan(cwd, newRun), /read-article/);
  await put(planPaths.acceptance, plan);
  const approved = await sealStagePlan(cwd, newRun);
  const run = { ...newRun, planDigest: approved.digest, requirements: approved.requirements };
  await verifyFreeze(cwd, run, { checks: true });
  assert.deepEqual(approved.requirements.rows[0].caseIds, ['opens-saved-article']);
  await put('.appfoundry/requirements.json', '{}');
  await assert.rejects(verifyFreeze(cwd, run), /changed.*requirements.json/);
  brief.assurance = { version: 1, links: [
    { source: 'idea-1', targets: ['read-article.empty'] }, { source: 'prd-1', targets: ['read-article'] },
  ], rules: [{ feature: 'read-article', entity: 'article', access: { reader: 'allow' }, effects: {},
    exceptions: [{ edge: 1, expected: 'Show an empty library' }] }] };
  await put('.appfoundry/brief.json', brief);
  const materialized = contentDigest({ brief, productMarkdown: '# PRODUCT\n' });
  const reviewed = { ...newRun, requirementsPolicy: 2, specification: { materialized } };
  const sealed = await sealStagePlan(cwd, reviewed);
  assert.equal(sealed.requirements.rows[0].scenarios.length, 2);
  await put('.appfoundry/PRODUCT.md', '# PRODUCT\nA new requirement.');
  await assert.rejects(sealStagePlan(cwd, reviewed), /偏离/);
  await put('.appfoundry/PRODUCT.md', '# PRODUCT\n');
  feature.decisions.empty.value = 'Redirect to account';
  await put('.appfoundry/brief.json', brief);
  await assert.rejects(sealStagePlan(cwd, reviewed), /偏离/);
});

test('a service-only feature maps to an OpenAPI operation and backend case without a fictional page', async t => {
  const { cwd, put, manifest } = await fixture(t);
  const brief = JSON.parse(await readFile(join(cwd, '.appfoundry/brief.json')));
  brief.version = 2;
  const feature = {
    id: 'read-article', kind: 'view', title: 'Read', needs: [1], steps: [1], edges: [1],
    page: { id: 'library', route: '/', states: ['default'] }, expected: 'Show the article',
    decisions: { empty: { source: 'confirmed', value: 'Show empty library' },
      failure: { source: 'default', value: 'Allow retry' } },
  };
  brief.flows[0].features = [feature];
  const background = {
    id: 'sync-library', title: 'Sync saved articles', kind: 'action', operationId: 'sync',
    needs: [1], steps: [1], edges: [1], expected: 'Changes are persisted',
    decisions: { duplicates: { source: 'confirmed', value: 'Merge by ID' }, failure: { source: 'fact', value: 'Keep local copy' } },
  };
  brief.flows.push({ ...brief.flows[0], id: 'sync-on-connect', trigger: 'Network recovered', steps: ['Sync pending changes'],
    edgeCases: ['Another interruption'], success: 'Library updated', features: [background] });
  const plan = structuredClone(criteria);
  plan.cases[0].featureIds = [feature.id];
  plan.cases.push({ ...plan.cases[0], id: 'sync-persists', flowIds: ['sync-on-connect'], featureIds: [background.id],
    steps: ['Sync pending changes'], expected: 'Changes are persisted' });
  await put('.appfoundry/brief.json', brief);
  await put(planPaths.acceptance, plan);
  await put('.appfoundry/openapi.json', { openapi: '3.1.0', info: { title: 'Sync', version: '1' },
    paths: { '/sync': { post: { operationId: 'sync', responses: { 200: { description: 'OK' } } } } } });
  await put('.appfoundry/fixtures.json', { version: 1, operations: { sync: { success: { count: 1 }, errors: {} } } });
  const approved = await sealStagePlan(cwd, newRun);
  const run = { ...newRun, planDigest: approved.digest, requirements: approved.requirements };
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /sync-persists/);
  manifest.checks.push({ id: 'sync', kind: 'backend', cwd: '.', script: 'test', testFiles: ['sync.test.mjs'], caseIds: ['sync-persists'] });
  await put('.appfoundry/checks.json', manifest);
  const pkg = JSON.parse(await readFile(join(cwd, 'package.json')));
  pkg.scripts.test = 'node --test sync.test.mjs';
  await put('package.json', pkg);
  await put('sync.test.mjs', `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { writeFile, readFile } from 'node:fs/promises';
    async function sync(request) {
      if (new URL(request.url).pathname !== '/sync' || request.method !== 'POST') return new Response(null, { status: 404 });
      const items = await request.json();
      const unique = new Map(items.map(item => [item.id, item]));
      await writeFile('saved.json', JSON.stringify([...unique.values()]));
      return Response.json({ count: unique.size });
    }
    test('sync-persists', async () => {
      const saved = [{ id: 'article' }];
      const response = await sync(new Request('https://example.test/sync',
        { method: 'POST', body: JSON.stringify([...saved, ...saved]) }));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { count: 1 });
      assert.deepEqual(JSON.parse(await readFile('saved.json')), saved);
    });`);
  await verifyFreeze(cwd, run, { checks: true });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = execFileSync(process.execPath, ['--test', 'sync.test.mjs'], { cwd, env, encoding: 'utf8' });
  assert.match(result, /sync-persists/);
  manifest.checks.at(-1).caseIds.push('opens-saved-article');
  await put('.appfoundry/checks.json', manifest);
  await assert.rejects(verifyFreeze(cwd, run, { checks: true }), /cannot verify/);
});
