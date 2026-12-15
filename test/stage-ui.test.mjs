import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { planReactHandoff, seedReactFrontend } from '../lib/react-handoff.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { capturePrototypes } from '../lib/stage-prototype.mjs';
import { launchChromium } from '../lib/browser-host.mjs';
import { checkSlice, checkSliceScope, productSlices } from '../lib/product-slices.mjs';
import { bundlePage, openPreview, reactComponents, reactPage, reactStyles, usesReactPrototype, withReactBaseline } from '../lib/react-prototype.mjs';
import {
  validateReactReuse,
  validateSurfaceImplementation,
  validateSurfacePages,
  validateSurfacePlan,
} from '../lib/stage-ui.mjs';

const webRun = { protocolVersion: 4, mode: 'new', platforms: ['web'] };
const landingPage = { id: 'home', title: 'Home', platform: 'web', surface: 'landing', route: '/' };
const productPage = { id: 'app', title: 'App', platform: 'web', surface: 'product', route: '/app' };
const landing = { platform: 'web', surface: 'landing', entryFile: 'app/(marketing)/page.tsx' };
const product = {
  platform: 'web',
  surface: 'product',
  entryFile: 'app/(product)/layout.tsx',
  componentLibrary: {
    name: 'shadcn/ui',
    source: 'shadcn',
    configFile: 'components.json',
    usageFile: 'app/(product)/app/page.tsx',
    module: '@/components/ui/button',
  },
};

function catalog(...pages) {
  return { version: 1, pages };
}

function architecture(...uiSurfaces) {
  return { version: 1, uiSurfaces };
}

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-surface-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  async function put(path, value) {
    const file = join(cwd, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  async function putSpecs(pages, plan) {
    await put('.appfoundry/pages.json', pages);
    await put('.appfoundry/architecture.json', plan);
  }
  return { cwd, put, putSpecs };
}

test('React handoff copies into the declared workspace and guards the source, theme and import chain', async t => {
  const { cwd, put, putSpecs } = await fixture(t);
  const app = { ...landing, entryFile: 'web/src/main.jsx', tokenSource: 'web/src/approved/theme.css' };
  const docs = { ...architecture(app), targets: [{ platform: 'web', workspace: 'web' }] };
  const pages = catalog(landingPage);
  const index = { version: 1, images: ['zh', 'en'].map(locale => ({
    source: reactPage('home'), pageId: 'home', platform: 'web', locale,
  })), supportFiles: [reactStyles, '.appfoundry/prototype/_tokens.css'] };
  const scope = { version: 1, frontend: ['web/src/**'], backend: [] };
  const jsx = 'export default function Home() { return <main>Home</main> }';
  const entry = 'import "./approved/theme.css"; import Home from "./approved/home"; export default function App(){return <Home/>}';
  await putSpecs(pages, docs);
  await put('.appfoundry/implementation.json', scope);
  await put('.appfoundry/acceptance.json', { cases: [] });
  await put('.appfoundry/design-tokens.json', { color: {}, typography: { sizes: { caption: 12, body: 16, section: 24, heading: 32 } } });
  await put('.appfoundry/prototype/images.json', index);
  await put(index.supportFiles[1], ':root { --type-caption:12px; --type-body:16px; --type-section:24px; --type-heading:32px }');
  await put(reactStyles, 'body {margin:0}');
  await put(reactPage('home'), jsx);
  await assert.rejects(planReactHandoff(cwd, docs, pages, { frontend: ['other'] }), /ownership/);
  const plan = await planReactHandoff(cwd, docs, pages, scope);
  await seedReactFrontend(cwd, plan);
  const approved = plan.pages[0].file;
  assert.equal(await readFile(join(cwd, approved), 'utf8'), jsx);
  await put(app.entryFile, 'import "./approved/theme.css"; import "./approved/home";');
  await assert.rejects(validateReactReuse(cwd, docs, pages, scope), /import and render/);
  await put(app.entryFile, entry.replace('<Home/>', '<main>Unrelated</main>'));
  await assert.rejects(validateReactReuse(cwd, docs, pages, scope), /import and render/);
  await put(app.entryFile, entry);
  const run = { ...webRun, protocolVersion: 10 };
  await validateSurfaceImplementation(cwd, run);
  assert.equal(usesReactPrototype({ ...run, protocolVersion: 9 }), false);
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-f', '.');
  git('commit', '-qm', 'Approved home page');
  const baseCommit = git('rev-parse', 'HEAD');
  assert.ok(usesReactPrototype(await withReactBaseline(cwd, { ...run, mode: 'incremental', baseCommit })));
  await put(reactPage('home'), jsx.replace('>Home', '>Start'));
  await seedReactFrontend(cwd, plan, baseCommit);
  await validateReactReuse(cwd, docs, pages, scope);
  await put(approved, jsx + ' // local edit');
  await assert.rejects(seedReactFrontend(cwd, plan, baseCommit), /customized/);
  await assert.rejects(validateReactReuse(cwd, docs, pages, scope), /differs from approved/);
  await mkdir(join(cwd, 'other'));
  await symlink(join(cwd, 'other'), join(cwd, 'unsafe'));
  await assert.rejects(seedReactFrontend(cwd, { copies: [], adapter: 'unsafe/src/root.jsx' }), /symlinks/);
});

test('a standalone landing page needs its own entry and no product component library', async (t) => {
  const { cwd, put, putSpecs } = await fixture(t);
  const pages = catalog(landingPage);
  const plan = architecture(landing);
  assert.doesNotThrow(() => validateSurfacePages(pages, webRun));
  assert.doesNotThrow(() => validateSurfacePlan(pages, plan, webRun));
  await putSpecs(pages, plan);
  await put(landing.entryFile, 'export default function Home() { return <main>Learn more</main>; }');
  await validateSurfaceImplementation(cwd, webRun);
});

test('the UI plan covers catalog surfaces and keeps landing and product entry files distinct', () => {
  const pages = catalog(landingPage, productPage);
  assert.doesNotThrow(() => validateSurfacePlan(pages, architecture(landing, product), webRun));
  assert.throws(() => validateSurfacePlan(pages, architecture(
    { ...landing, entryFile: product.entryFile.toUpperCase() },
    product,
  ), webRun));
  assert.throws(() => validateSurfacePlan(pages, architecture(landing), webRun));
  assert.throws(() => validateSurfacePlan(catalog(landingPage), architecture(landing, product), webRun));
  assert.doesNotThrow(() => validateSurfacePlan(pages, architecture(
    landing,
    { platform: product.platform, surface: product.surface, entryFile: product.entryFile },
  ), webRun));
  assert.throws(() => validateSurfacePlan(pages, architecture(
    { ...landing, entryFile: '../other-checkout/app/page.tsx' },
    product,
  ), webRun));
});

test('a mixed project can omit component libraries and must validate any library it declares', () => {
  const run = { protocolVersion: 22, mode: 'new', platforms: ['web', 'mobile'] };
  const pages = catalog(productPage, { ...productPage, id: 'native', platform: 'mobile' });
  const web = { platform: 'web', surface: 'product', entryFile: 'web/App.tsx' };
  const mobile = { platform: 'mobile', surface: 'product', entryFile: 'mobile/App.tsx' };
  assert.doesNotThrow(() => validateSurfacePlan(pages, architecture(web, mobile), run));
  for (const plan of [
    architecture({ ...web, componentLibrary: {} }, mobile),
    architecture(web, { ...mobile, componentLibrary: {} }),
  ]) {
    assert.throws(() => validateSurfacePlan(pages, plan, run), /named component library/);
  }
});

test('v4 requires catalog surface labels and restricts landing pages to the web', () => {
  assert.throws(() => validateSurfacePages(catalog({ ...productPage, surface: undefined }), webRun));
  const mobileRun = { ...webRun, platforms: ['mobile'] };
  assert.throws(() => validateSurfacePages(catalog({ ...landingPage, platform: 'mobile' }), mobileRun));
});

test('the implemented shadcn product imports the configured UI source', async (t) => {
  const { cwd, put, putSpecs } = await fixture(t);
  await putSpecs(catalog(landingPage, productPage), architecture(landing, product));
  await put(landing.entryFile, 'export default function Home() { return <main>Learn more</main>; }');
  await put(product.entryFile, 'export default function AppLayout({ children }) { return <main>{children}</main>; }');
  await put(product.componentLibrary.configFile, {
    $schema: 'https://ui.shadcn.com/schema.json',
    aliases: { components: '@/components', ui: '@/components/ui', utils: '@/lib/utils' },
  });
  const componentPath = 'components/ui/button.tsx';
  const component = 'export function Button() { return <button type="button">Open</button>; }';
  await put(componentPath, component);
  await put(product.componentLibrary.usageFile, [
    'import { Button } from "@/components/ui/button";',
    'export default function AppPage() { return <Button />; }',
  ].join('\n'));
  await validateSurfaceImplementation(cwd, webRun);

  await rm(join(cwd, componentPath));
  await assert.rejects(validateSurfaceImplementation(cwd, webRun));
  await put(componentPath, component);
  for (const aliases of [{}, { ui: '@/unrelated' }]) {
    await put(product.componentLibrary.configFile, { aliases });
    await assert.rejects(validateSurfaceImplementation(cwd, webRun));
  }
  await put(product.componentLibrary.configFile, { aliases: { ui: '@/components/ui' } });
  await put(product.componentLibrary.usageFile, [
    'import type { ButtonProps } from "@/components/ui/button";',
    'const label = "@/components/ui/button";',
    'export default function AppPage() { return <p>{label}</p>; }',
  ].join('\n'));
  await assert.rejects(validateSurfaceImplementation(cwd, webRun));
});

test('a native product can use a declared package and an actual component import', async (t) => {
  const { cwd, put, putSpecs } = await fixture(t);
  const mobileRun = { ...webRun, platforms: ['mobile'] };
  const mobileProduct = {
    platform: 'mobile',
    surface: 'product',
    entryFile: 'apps/mobile/app/_layout.tsx',
    componentLibrary: {
      name: 'react-native-paper',
      source: 'package',
      configFile: 'apps/mobile/package.json',
      usageFile: 'apps/mobile/app/index.tsx',
      module: 'react-native-paper',
    },
  };
  await putSpecs(catalog({ ...productPage, platform: 'mobile', route: '/' }), architecture(mobileProduct));
  await put(mobileProduct.entryFile, 'export default function Layout({ children }) { return children; }');
  await put(mobileProduct.componentLibrary.configFile, { dependencies: { 'react-native-paper': '^5.0.0' } });
  await put(mobileProduct.componentLibrary.usageFile, [
    'import { Button } from "react-native-paper";',
    'export default function Tasks() { return <Button>Tasks</Button>; }',
  ].join('\n'));
  await validateSurfaceImplementation(cwd, mobileRun);

  await put(mobileProduct.componentLibrary.configFile, { dependencies: { 'react-native': '^0.80.0' } });
  await assert.rejects(validateSurfaceImplementation(cwd, mobileRun));
});

test('incremental projects can continue to import an incumbent shared UI source', async (t) => {
  const { cwd, put, putSpecs } = await fixture(t);
  const incremental = { ...webRun, mode: 'incremental' };
  const incumbent = {
    ...product,
    componentLibrary: {
      name: 'Shared product UI',
      source: 'existing',
      configFile: 'components/shared/button.tsx',
      usageFile: product.componentLibrary.usageFile,
      module: '@/components/shared/button',
    },
  };
  const pages = { ...catalog(productPage), changedPageIds: [productPage.id] };
  const plan = architecture(incumbent);
  assert.throws(() => validateSurfacePlan(pages, plan, webRun));
  await putSpecs(pages, plan);
  await put(incumbent.entryFile, 'export default function Layout({ children }) { return children; }');
  await put(incumbent.componentLibrary.configFile, 'export function Button() { return <button>Open</button>; }');
  await put(incumbent.componentLibrary.usageFile, [
    'import { Button } from "@/components/shared/button";',
    'export default function App() { return <Button />; }',
  ].join('\n'));
  await validateSurfaceImplementation(cwd, incremental);
});

test('implementation rejects symlinked surface entries and leaves old runs compatible', async (t) => {
  const { cwd, put, putSpecs } = await fixture(t);
  const legacy = { ...webRun, protocolVersion: 3 };
  assert.doesNotThrow(() => validateSurfacePlan(catalog({ ...landingPage, surface: undefined }), {}, legacy));
  await validateSurfaceImplementation(cwd, legacy);

  await putSpecs(catalog(landingPage), architecture(landing));
  await put('standalone.tsx', 'export default function Home() { return <main>Home</main>; }');
  const entry = join(cwd, landing.entryFile);
  await mkdir(dirname(entry), { recursive: true });
  await symlink(join(cwd, 'standalone.tsx'), entry);
  await assert.rejects(validateSurfaceImplementation(cwd, webRun));
});

test('incremental changes can keep product pages without a component library', () => {
  const incremental = { ...webRun, mode: 'incremental' };
  const untouched = { platform: 'web', surface: 'product', entryFile: product.entryFile };
  const pages = { ...catalog(landingPage, productPage), changedPageIds: [landingPage.id] };
  const plan = architecture(landing, untouched);
  assert.doesNotThrow(() => validateSurfacePlan(pages, plan, incremental));
  assert.doesNotThrow(() => validateSurfacePlan(
    { ...pages, changedPageIds: [landingPage.id, productPage.id] },
    plan,
    incremental,
  ));
});

test('manual shadcn setup can name its imported component without components.json', async (t) => {
  const { cwd, put, putSpecs } = await fixture(t);
  const componentFile = 'components/ui/button.tsx';
  const manual = {
    ...product,
    componentLibrary: {
      name: 'shadcn/ui',
      source: 'shadcn',
      usageFile: product.componentLibrary.usageFile,
      module: '@/components/ui/button',
      componentFile,
    },
  };
  await putSpecs(catalog(productPage), architecture(manual));
  await put(manual.entryFile, 'export default function Layout({ children }) { return children; }');
  await put(componentFile, 'export function Button() { return <button>Open</button>; }');
  await put(manual.componentLibrary.usageFile, [
    'import { Button } from "@/components/ui/button";',
    'export default function App() { return <Button />; }',
  ].join('\n'));
  await validateSurfaceImplementation(cwd, webRun);
});

test('declared themes must be imported and allow custom semantic colors', async t => {
  const { cwd, put, putSpecs } = await fixture(t);
  const run = { ...webRun, protocolVersion: 8 };
  const theme = 'app/brand.css';
  await putSpecs(catalog(landingPage), architecture({ ...landing, tokenSource: theme }));
  await put(landing.entryFile, 'import "../brand.css"; export default function Home() { return <main>Learn more</main>; }');
  await put('.appfoundry/design-tokens.json', { color: {
    background: '#F3F6FA', surface: '#FFFFFF', text: '#172739', accent: '#164DB0', onAccent: '#FFFFFF',
  } });
  const css = `:root {
    --paper: #ffffff;
    --color-background: #F3F6FA;
    --color-surface: var(--paper);
    --color-text: #172739;
    --color-accent: #164DB0;
    --color-on-accent: var(--paper);
  }`;
  await put(theme, css);
  await validateSurfaceImplementation(cwd, run);
  await put(landing.entryFile, 'export default function Home() { return <main>Learn more</main>; }');
  await assert.rejects(validateSurfaceImplementation(cwd, run), /must load the declared tokenSource/);
  await put('app/layout.tsx', 'import "./shell.css"');
  await put('app/shell.css', '@import url("./brand.css");');
  await validateSurfaceImplementation(cwd, run);
  await put(theme, css.replace('#164DB0', '#090435'));
  await validateSurfaceImplementation(cwd, run);
  await validateSurfaceImplementation(cwd, webRun);
  await put(theme, css);
  await putSpecs(catalog(landingPage), architecture({ ...landing, entryFile: 'landing.html', tokenSource: theme }));
  await put('index.html', '<link rel="stylesheet" href="app/brand.css">');
  await put('landing.html', '<main><h1>Landing</h1></main>');
  await assert.rejects(validateSurfaceImplementation(cwd, run), /must load the declared tokenSource/);
  await put('landing.html', '<style>@import url(app/brand.css);</style><main><h1>Landing</h1></main>');
  await validateSurfaceImplementation(cwd, run);
});

test('custom duration and easing choices remain independent of the optional motion tokens', async t => {
  const { cwd, put, putSpecs } = await fixture(t);
  const run = { ...webRun, protocolVersion: 8 };
  const theme = 'app/brand.css';
  await putSpecs(catalog(landingPage), architecture({ ...landing, tokenSource: theme }));
  await put(landing.entryFile, 'import "../brand.css"; export default function Home() { return <main>Learn more</main>; }');
  await put('.appfoundry/design-tokens.json', {
    color: { background: '#F3F6FA', surface: '#FFFFFF', text: '#172739', accent: '#164DB0', onAccent: '#FFFFFF' },
    motion: {
      duration: { fast: 100, normal: 160, panel: 220 },
      easing: {
        standard: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
        enter: 'cubic-bezier(0, 0.4, 0, 1)',
        exit: 'ease-in',
      },
      reducedMotion: 'static',
      patterns: ['route-transition'],
    },
  });
  const css = `:root {
    --color-background: #F3F6FA;
    --color-surface: #FFFFFF;
    --color-text: #172739;
    --color-accent: #164DB0;
    --color-on-accent: #FFFFFF;
    --t-fast: 100ms;
    --motion-fast: var(--t-fast);
    --motion-normal: 160ms;
    --motion-panel: 220ms;
    --ease-standard: cubic-bezier(.2,.8,.2,1);
    --ease-enter: cubic-bezier(0, .4, 0, 1);
    --ease-exit: ease-in;
  }`;
  await put(theme, css);
  await validateSurfaceImplementation(cwd, run);

  await put(theme, css.replace('160ms', '240ms'));
  await validateSurfaceImplementation(cwd, run);

  await put(theme, css.replace('ease-in', 'linear'));
  await validateSurfaceImplementation(cwd, run);
});

test('custom themes allow CSS overrides and preserve the approved artwork bytes', async t => {
  const { cwd, put, putSpecs } = await fixture(t);
  const run = { ...webRun, protocolVersion: 9 };
  const theme = 'app/brand.css';
  assert.doesNotThrow(() => validateSurfacePlan(catalog(landingPage), architecture(landing), run));
  await putSpecs(catalog(landingPage), architecture({ ...landing, tokenSource: theme }));
  await put(landing.entryFile, 'import "../brand.css"; export default function Home() { return <main/>; }');
  await put('.appfoundry/acceptance.json', { cases: [{ visualAssets: [{ id: 'scene', pageId: 'home', file: 'public/scene.png' }] }] });
  await put('.appfoundry/prototype/images.json', { visualAssets: [{ id: 'scene', path: '.appfoundry/prototype/visuals/scene.png' }] });
  await put('.appfoundry/prototype/visuals/scene.png', 'approved');
  await put('public/scene.png', 'changed');
  const sizes = { caption: 12, body: 16, section: 24, heading: 64 };
  const tokens = { color: { background: '#ffffff', text: '#000000', focus: '#ff0000' }, typography: { sizes } };
  await put('.appfoundry/design-tokens.json', tokens);
  const base = ':root{--color-background:oklch(100% 0 0);--color-text:rgb(0 0 0);--color-focus:hsl(0 100% 50%);' +
    Object.entries(sizes).map(([key, value]) => '--type-' + key + ':' + value + 'px').join(';') + '}';
  await put(theme, base);
  await assert.rejects(validateSurfaceImplementation(cwd, run), /differs from approved/);
  await put('public/scene.png', 'approved');
  await validateSurfaceImplementation(cwd, run);
  await put('.appfoundry/design-tokens.json', { ...tokens, motion: { reducedMotion: 'static' } });
  await validateSurfaceImplementation(cwd, run);
  await put(theme, base.replace('--color-focus:', '--unused:') + '@media print{:root{--color-focus:red}}');
  await validateSurfaceImplementation(cwd, run);
});

test('mixed web surfaces declare a real product region or a specific reason for omission', () => {
  const run = { ...webRun, protocolVersion: 29 };
  const plan = { pageId: 'app', region: 'stock', proof: 'Undo restores the same batch' };
  const source = { ...productPage, regions: [{ id: 'stock' }] };
  const validate = productSlice => validateSurfacePages(catalog({ ...landingPage, productSlice }, source), run);
  validate(plan);
  validate({ reason: 'All included records are private.' });
  validateSurfacePages(catalog(landingPage), run);
  validateSurfacePages(catalog(landingPage, source), { ...run, protocolVersion: 28 });
  for (const invalid of [undefined, {}, { ...plan, reason: 'both' }, { ...plan, pageId: 'home' },
    { ...plan, region: 'missing' }, { ...plan, proof: '' }]) {
    assert.throws(() => validate(invalid), /productSlice/);
  }
});

test('incremental slice moves include both importers and leave unrelated edits local', () => {
  const landing = { ...landingPage, productSlice: { pageId: 'app', region: 'stock', proof: 'Batch count' } };
  const other = { ...productPage, id: 'detail' };
  const baseline = new Map([landing, productPage, other].map(p => [p.id, p]));
  const check = (page, ...changedPageIds) => checkSliceScope(baseline, {
    pages: [productPage, other, ...page ? [page] : []], changedPageIds,
  });
  check({ ...landing, title: 'Updated' }, 'home');
  check(landing, 'app');
  assert.throws(() => check(null), /app in changedPageIds/);
  check(null, 'app');
  assert.throws(() => check(landingPage, 'home'), /app in changedPageIds/);
  const moved = { ...landing, productSlice: { ...landing.productSlice, pageId: 'detail' } };
  assert.throws(() => check(moved, 'home', 'app'), /detail in changedPageIds/);
  assert.throws(() => check(moved, 'home', 'detail'), /app in changedPageIds/);
  check(moved, 'home', 'app', 'detail');
  baseline.set('home', landingPage);
  assert.throws(() => check(landing, 'home'), /app in changedPageIds/);
  check(landing, 'home', 'app');
});

test('shared components contribute Tailwind styles, render in both languages and ship unchanged',
  { skip: chromiumUnavailable }, async t => {
    const { cwd, put } = await fixture(t);
    const run = { ...webRun, id: 'journal', protocolVersion: 34 };
    const today = { ...productPage, regions: [{ id: 'journal', shows: ['day'] }] };
    const pages = catalog(today, { ...today, id: 'history', route: '/history' });
    const components = `export function Heading({title}) {return <h1 className="tracking-wide">{title}</h1>}`;
    await put(reactComponents, components);
    await put('.appfoundry/design-tokens.json', { color: {}, typography: { sizes: {} } });
    await put(reactStyles, '@tailwind utilities; main{color:#123}');
    for (const page of pages.pages) await put(reactPage(page.id), `
      import { Heading } from './_components.jsx';
      export default function Page({locale,setLocale}) {
        return <main><nav data-locale-switcher=""><button onClick={()=>setLocale('zh-CN')}>中文</button>
          <button onClick={()=>setLocale('en')}>English</button></nav>
          <section data-af-region="journal"><Heading title={locale==='en'?'Today':'今天'}/></section></main>
      }`);
    const capture = await capturePrototypes({ cwd, run, catalog: pages });
    assert.ok(capture.checkpointPaths.includes(reactComponents));
    assert.equal(capture.newImages.length, 8);
    assert.ok(capture.diagnostics.every(record => !record.findings.some(f => f.code === 'heading-count')));
    const entry = { platform: 'web', surface: 'product', entryFile: 'src/main.jsx', tokenSource: 'src/approved/theme.css' };
    const plan = { ...architecture(entry), targets: [{ platform: 'web', workspace: '.' }] };
    const ownership = { frontend: ['src/**'] };
    const handoff = await planReactHandoff(cwd, plan, pages, ownership);
    await seedReactFrontend(cwd, handoff);
    await put(entry.entryFile, 'import "./approved/theme.css";import Root from "./approved/LocaleRoot";' +
      'import App from "./approved/app";import History from "./approved/history";export default () => <Root page={location.pathname==="/" ? App : History}/>;');
    await validateReactReuse(cwd, plan, pages, ownership, run);
    assert.match(await readFile(join(cwd, handoff.theme), 'utf8'), /[.]tracking-wide/);
    const file = 'src/approved/_components.jsx';
    assert.equal(await readFile(join(cwd, file), 'utf8'), components);
    await put(file, components + '\n// edited');
    await assert.rejects(validateReactReuse(cwd, plan, pages, ownership, run), /differs from approved/);
  });

test('a shared product view renders on both surfaces and ships unchanged without importing the private app',
  { skip: chromiumUnavailable }, async t => {
    const { cwd, put } = await fixture(t);
    const run = { ...webRun, id: 'sample', protocolVersion: 29 };
    const pages = catalog({ ...landingPage, productSlice: { pageId: 'app', region: 'stock', proof: 'Batch count' } },
      { ...productPage, regions: [{ id: 'stock', shows: ['count'] }] });
    const [slice] = productSlices(pages.pages);
    const jsx = `import {useState} from 'react';
      export default function Batch({locale}) {
        const [count, setCount] = useState(2);
        return <button data-af-slice="home" onClick={() => setCount(count-1)}>{locale === "en" ? "Berries" : "草莓"} {count}</button>;
      }`;
    const source = `import Batch from "./ProductSlice-home.jsx";
      export default function Page({locale,setLocale}) {
        return <main><nav data-locale-switcher=""><button onClick={()=>setLocale('zh-CN')}>中文</button>
        <button onClick={()=>setLocale('en')}>English</button></nav><h1>{locale==='en'?'Batch':'批次'}</h1>
        <section data-af-region="stock"><Batch locale={locale}/></section></main>
      }`;
    await put('.appfoundry/design-tokens.json', { color: {}, typography: { sizes: {} } });
    await put(reactStyles, 'main{color:#123}');
    await put(slice.source, jsx);
    for (const page of pages.pages) await put(reactPage(page.id), source);
    const capture = await capturePrototypes({ cwd, run, catalog: pages });
    assert.ok(capture.checkpointPaths.includes(slice.source));
    assert.equal(capture.newImages.length, 10);
    const entries = ['landing', 'product'].map(surface => ({ platform: 'web', surface,
      entryFile: 'src/' + surface + '.jsx', tokenSource: 'src/approved/theme.css' }));
    const plan = { ...architecture(...entries), targets: [{ platform: 'web', workspace: '.' }] };
    const ownership = { frontend: ['src/**'] };
    const handoff = await planReactHandoff(cwd, plan, pages, ownership);
    await seedReactFrontend(cwd, handoff);
    for (const entry of entries) await put(entry.entryFile, 'import "./approved/theme.css"; import Page from "./approved/' +
      (entry.surface === 'landing' ? 'home' : 'app') + '.jsx";export default () => <Page/>');
    await validateReactReuse(cwd, plan, pages, ownership);
    await put('src/approved/ProductSlice-home.jsx', jsx.replace('Berries', 'Changed'));
    await assert.rejects(validateReactReuse(cwd, plan, pages, ownership), /differs/);
    await assert.rejects(bundlePage(source, 'unrelated'), /unsupported preview import/);
    await assert.rejects(bundlePage(source, 'home', [{ ...slice, jsx: 'import "./app.jsx";' + jsx }]), /unsupported preview import/);
    const browser = await launchChromium({ headless: true });
    t.after(() => browser.close());
    for (const visible of [true, false]) {
      const pageSource = visible ? source : source.replace('<Batch locale={locale}/>', '<b data-af-slice="home">Fake</b>');
      const bundle = await bundlePage(pageSource, 'home', [{ ...slice, jsx }]);
      const preview = await openPreview(browser, { bundle, locale: 'en', assets: new Map(), css: 'main{}' });
      try {
        await preview.load();
        if (!visible) {
          await assert.rejects(checkSlice(preview.page, slice, 'home'), /visibly render/);
          continue;
        }
        await checkSlice(preview.page, slice, 'home');
        await preview.page.getByText('Berries 2').press('Enter');
        await preview.page.getByText('中文').click();
        assert.equal(await preview.page.locator('[data-af-slice]').innerText(), '草莓 1');
        preview.check();
      } finally {
        await preview.context.close();
      }
    }
  });
