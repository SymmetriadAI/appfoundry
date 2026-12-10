import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appIconAssets, appIconExports, appIconSource } from '../lib/stage-app-icon.mjs';
import { designFiles, landingCase, landingRoot, selectionPath } from '../lib/landing-pipeline.mjs';
import { brandLogoPath } from '../lib/stage-brand-logo.mjs';
import { planPaths, sealStagePlan, validateStagePlan, verifyFreeze } from '../lib/stage-plan.mjs';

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

test('v5 requires installable app icon acceptance and freezes icon exports', async (t) => {
  const { cwd, put } = await fixture(t);
  const iconRun = { ...newRun, protocolVersion: 5 };
  const pagesPath = '.appfoundry/pages.json';
  const pages = JSON.parse(await readFile(join(cwd, pagesPath), 'utf8'));
  pages.pages[0].surface = 'landing';
  await put(pagesPath, pages);
  const architecture = JSON.parse(await readFile(join(cwd, planPaths.architecture), 'utf8'));
  architecture.uiSurfaces = [{ platform: 'web', surface: 'landing', entryFile: 'app/page.tsx' }];
  await put(planPaths.architecture, architecture);
  await assert.rejects(sealStagePlan(cwd, iconRun), /Missing application icon/);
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
  await assert.rejects(sealStagePlan(cwd, logoRun), /Missing brand logo for the new project/);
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

test('v8 blocks missing landing visual criteria and freezes the actual research and copy before implementation', async t => {
  const { cwd, put } = await fixture(t);
  const run = { ...newRun, protocolVersion: 8 };
  const read = async path => JSON.parse(await readFile(join(cwd, path), 'utf8'));
  const pages = await read('.appfoundry/pages.json');
  const page = pages.pages[0];
  page.surface = 'landing';
  await put('.appfoundry/pages.json', pages);
  const architecture = await read(planPaths.architecture);
  architecture.uiSurfaces = [{ platform: 'web', surface: 'landing', entryFile: 'app/page.tsx' }];
  await put(planPaths.architecture, architecture);
  await put('.appfoundry/prototype/images.json', { version: 1, images: [], logo: { runId: run.id, path: brandLogoPath, width: 100, height: 100 } });
  await put(brandLogoPath, 'fixture logo');
  const cases = [...criteria.cases, ...['brand-logo-web', 'web-i18n-landing'].map(id => ({ ...criteria.cases[1], id }))];
  await put(planPaths.acceptance, { version: 1, cases });
  await assert.rejects(sealStagePlan(cwd, run), /Missing landing visual acceptance/);
  cases.push({ ...criteria.cases[1], id: landingCase(page) });
  await put(planPaths.acceptance, { version: 1, cases });
  await assert.rejects(sealStagePlan(cwd, run), /selection.json/);
  await put(selectionPath, { version: 1, runId: run.id, pages: [page.id], referenceIds: ['linear', 'subframe'] });
  for (const name of designFiles) await put(landingRoot + '/' + name, 'Accepted material for ' + name);
  const { digest } = await sealStagePlan(cwd, run);
  await verifyFreeze(cwd, { ...run, planDigest: digest });
  await put(landingRoot + '/COPY.md', 'Changed after approval.');
  await assert.rejects(verifyFreeze(cwd, { ...run, planDigest: digest }), /Frozen specification changed.*COPY.md/);
});
