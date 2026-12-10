import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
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
  assert.throws(() => validateSurfacePlan(pages, architecture(
    landing,
    { platform: product.platform, surface: product.surface, entryFile: product.entryFile },
  ), webRun));
  assert.throws(() => validateSurfacePlan(pages, architecture(
    { ...landing, entryFile: '../other-checkout/app/page.tsx' },
    product,
  ), webRun));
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

test('an incremental landing change retains untouched product pages without reselecting their library', () => {
  const incremental = { ...webRun, mode: 'incremental' };
  const untouched = { platform: 'web', surface: 'product', entryFile: product.entryFile };
  const pages = { ...catalog(landingPage, productPage), changedPageIds: [landingPage.id] };
  const plan = architecture(landing, untouched);
  assert.doesNotThrow(() => validateSurfacePlan(pages, plan, incremental));
  assert.throws(() => validateSurfacePlan(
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
