import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCommittedFile } from './workspace.mjs';
import { designVariables } from './design-variables.mjs';
import { readWebBaseline } from './web-baseline.mjs';
import { build } from 'esbuild';
import { compile } from 'tailwindcss';
import { assert, fileExists, paths, readJSON, replaceWorkerOutput, within } from './stage-files.mjs';

export const reactStyles = paths.prototype + '/_styles.css';
export const reactComponents = paths.prototype + '/_components.jsx';
export const componentImport = './_components.jsx';
export const sharedInstructions = 'For reusable elements across pages, import named components from "./_components.jsx" using static imports. Keep private data, navigation, runtime state and service calls in the page. Pass values and actions through props. The shared file may only import the allowed packages. Do not use it as a substitute for a declared product slice.';

export async function readComponents(cwd) {
  if (!await fileExists(cwd, reactComponents)) return;
  const jsx = await readFile(await within(cwd, reactComponents, { maxBytes: 1_000_000 }), 'utf8');
  assert(jsx.trim(), 'Remove the empty shared component file.');
  return jsx;
}
export const reactPage = id => paths.prototype + '/' + id + '.jsx';
export const usesReactPrototype = run => run.protocolVersion >= 10 &&
  (run.mode === 'new' || run.reuseReactViews === true) && run.platforms.includes('web');

// Imported projects keep their own stack. Only resume React authoring when
// the immutable baseline already contains worker-authored React views.
export async function withReactBaseline(cwd, run) {
  if (run.mode !== 'incremental' || !(run.protocolVersion >= 10) || !run.platforms.includes('web') ||
      !run.baseCommit) return run;
  const saved = await readCommittedFile(cwd, run.baseCommit, paths.prototypeIndex);
  if (!saved) return run;
  const index = JSON.parse(saved);
  const views = index.images?.filter(shot => shot.platform === 'web');
  if (!views?.length || !views.every(shot => shot.source === reactPage(shot.pageId)) ||
      !index.supportFiles?.includes(reactStyles)) return run;
  const webBaseline = run.protocolVersion >= 33 && await readWebBaseline(cwd, run.baseCommit);
  return { ...run, reuseReactViews: true, ...(webBaseline && { webBaseline }) };
}

const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const previewPackages = Object.freeze(['react', 'lucide-react', '@radix-ui/react-tabs', '@radix-ui/react-slot',
  '@radix-ui/react-dialog', '@radix-ui/react-popover', '@radix-ui/react-select']);
export const reactStyleInstructions = 'The worker provides :root --color-<kebab-case role>, --type-<size role>, --font-body, --font-<role> for each <role>Family, --space-<spacing>, --radius-<role>, --leading-<line height>, --weight-<role>, --motion-<duration>, --ease-<easing> from design-tokens.json. For optional Tailwind v4 utilities, put @tailwind utilities; at the start of _styles.css and use literal utility classes. No preflight.';
export const reactInstructions = `For each Web page write ONE .appfoundry/prototype/<id>.jsx with a default export React component Page({locale, setLocale}). The worker provides React 19, JSX, a stateful root and locale "zh-CN" or "en". Use a visible data-locale-switcher with accessible 中文 and English controls calling setLocale("zh-CN") or setLocale("en"). Never remount the page on language change. Translate all states and accessible names with keyed messages, keep live input and state. Set the localized title. Implement the real primary interaction and recovery states with React state and native controls. Use local data for a local product. For remote services isolate sample data in default props and expose event callbacks for live adapters. This component transfers directly to production.
Write responsive CSS once in ${reactStyles}. ${reactStyleInstructions} Import only from ${previewPackages.join(', ')} and explicitly allowed local modules. Keep page-specific components within the page file. Use complete literal asset paths like "/brand/logo.png" and "/visuals/<id>.png" including in data arrays. No path interpolation. No network, storage, build/config files, external fonts, ReactDOM, CSS or asset imports, HTML output, app entry point or scripts. The worker bundles once and mounts the same component independently for each locale, runs Chromium and audits all views. Ignore older no-script, HTML-file or CSS-only interaction notes for Web. For any native mobile pages only, retain the script-free standalone responsive <id>.html prototype contract.`;

export const reactVisualContract = `Render one visible H1 and one data-primary-action control when primaryAction is set, inside the first 1440×900 and 390×844 view. Use body and hero text ≥14px, compact metadata ≥12px. Respect approved typography, media, contrast and art direction. Support keyboard, reduced motion and full translated copy. On landing pages place the single data-locale-switcher in the global header, navigation or footer, verify tablet 768 as well. No extra application files.`;

// This same adapter is provided to the shipping frontend. It owns locale, never
// the identity or application state of the page.
export const localeRoot = `import React, { useLayoutEffect, useState } from 'react';

function initialLocale() {
  const url = new URL(window.location.href);
  const explicit = url.searchParams.get('lang');
  if (['en', 'zh-CN'].includes(explicit)) return explicit;
  try {
    const saved = localStorage.getItem('appfoundry.locale');
    if (['en', 'zh-CN'].includes(saved)) return saved;
  } catch { /* storage is optional */ }
  for (const lang of navigator.languages) {
    if (/^en(-|$)/i.test(lang)) return 'en';
    if (/^zh(-|$)/i.test(lang)) return 'zh-CN';
  }
  return 'zh-CN';
}

export default function LocaleRoot({ page: Page, ...props }) {
  const [locale, update] = useState(initialLocale);
  useLayoutEffect(() => { document.documentElement.lang = locale; }, [locale]);
  function setLocale(next) {
    if (next !== 'en' && next !== 'zh-CN') return;
    update(next);
    try { localStorage.setItem('appfoundry.locale', next); } catch { /* no persistence */ }
    const url = new URL(window.location.href);
    url.searchParams.set('lang', next);
    history.replaceState(history.state, '', url);
  }
  return <Page {...props} locale={locale} setLocale={setLocale} />;
}
`;

// Use virtual modules and the worker's own pinned packages. Never resolve an
// import, tsconfig, plugin or package manifest from the generated repository.
export async function bundlePage(jsx, name, slices = [], components) {
  return bundleViews([{ key: 'approved:page', name, jsx, slices }], `
    import { createRoot } from 'react-dom/client';
    import Page from 'approved:page';
    import LocaleRoot from 'approved:locale';
    createRoot(document.getElementById('root')).render(<LocaleRoot page={Page}/>);
  `, components);
}

// Only worker code supplies the entry module. Every authored view has its
// own virtual namespace and may reach only its approved shared slices.
export async function bundleViews(views, entry, components) {
  const modules = new Map(views.map(view => [view.key, view]));
  const slices = new Map(views.flatMap(view => view.slices.map(slice => [slice.name, slice])));
  const result = await build({
    absWorkingDir: root, write: false, bundle: true, platform: 'browser', format: 'iife',
    minify: true, jsx: 'automatic', logLevel: 'silent', tsconfigRaw: {},
    stdin: { resolveDir: root, loader: 'jsx', contents: entry },
    plugins: [{ name: 'approved-react', setup(api) {
      api.onResolve({ filter: /^approved:/ }, args => args.importer === '<stdin>' ? { path: args.path, namespace: 'preview' } : undefined);
      // The component module is a leaf. It cannot import another view,
      // a product slice, itself or any file from the generated checkout.
      if (components) {
        api.onResolve({ filter: /^\.\//, namespace: 'preview' }, args =>
          args.path === componentImport && args.kind === 'import-statement' && modules.has(args.importer)
            ? { path: reactComponents, namespace: 'preview' } : undefined);
        api.onLoad({ filter: /_components\.jsx$/, namespace: 'preview' }, args =>
          args.path === reactComponents ? { contents: components, loader: 'jsx', resolveDir: root } : undefined);
      }
      // Only the declared view can load its own in-memory slice.
      for (const { specifier, name, landing, jsx } of slices.values()) {
        api.onResolve({ filter: /^\.\//, namespace: 'preview' }, args =>
          args.kind === 'import-statement' && modules.get(args.importer)?.slices.some(item => item.name === name) && args.path === specifier
            ? { path: name, namespace: 'mounted' } : undefined);
        api.onLoad({ filter: /.*/, namespace: 'mounted' }, args => args.path === name ? {
          loader: 'jsx', resolveDir: root, contents: `
            import { useLayoutEffect } from 'react';
            import View from 'approved:shared';
            export default function Shared(props) {
              useLayoutEffect(() => {
                const key = ${JSON.stringify('data-mounted-' + landing)};
                document.documentElement.setAttribute(key, '');
                return () => document.documentElement.removeAttribute(key);
              }, []);
              return <View {...props}/>;
            }`,
        } : undefined);
        api.onResolve({ filter: /^approved:shared$/, namespace: 'mounted' }, args =>
          args.importer === name ? { path: name, namespace: 'preview' } : undefined);
        api.onLoad({ filter: /.*/, namespace: 'preview' }, args =>
          args.path === name ? { contents: jsx, loader: 'jsx', resolveDir: root } : undefined);
      }
      api.onLoad({ filter: /.*/, namespace: 'preview' }, args => ({
        contents: args.path === 'approved:locale' ? localeRoot : modules.get(args.path)?.jsx, loader: 'jsx', resolveDir: root,
      }));
      api.onResolve({ filter: /.*/, namespace: 'preview' }, args => {
        if (args.kind !== 'import-statement' || ![...previewPackages, 'react/jsx-runtime'].includes(args.path)) {
          throw new Error((modules.get(args.importer)?.name ?? args.importer) + ': unsupported preview import ' + args.path);
        }
      });
    } }],
  });
  return Buffer.from(result.outputFiles[0].contents);
}

export async function compileStyles(cwd, pageIds) {
  const tokens = await readJSON(cwd, paths.tokens);
  let css = await readFile(await within(cwd, reactStyles, { maxBytes: 200_000 }), 'utf8');
  const vars = designVariables(tokens);
  // Only the trusted Tailwind theme is compiled. Page styles remain data.
  if (/@tailwind\s+utilities\s*;/.test(css)) {
    const theme = await readFile(fileURLToPath(import.meta.resolve('tailwindcss/theme.css')), 'utf8');
    const compiler = await compile(theme + '\n@tailwind utilities;');
    const candidates = new Set();
    for (const id of pageIds) {
      const jsx = await readFile(await within(cwd, reactPage(id), { maxBytes: 1_000_000 }), 'utf8');
      for (const word of jsx.split(/[\s"'\x60<>]+/)) if (word && word.length < 300) candidates.add(word);
    }
    css = css.replace(/@tailwind\s+utilities\s*;/, () => compiler.build([...candidates]));
  }
  css = ':root{\n' + vars.join('\n') + '\n}\n' + css;
  assert(Buffer.byteLength(css) <= 500_000, 'React stylesheet exceeds 500 KB.');
  await replaceWorkerOutput(cwd, join(paths.prototype, '_tokens.css'), css);
  return css;
}

export function reactReferences(source, references, onReference) {
  for (const [, path] of source.matchAll(/["'\x60(](?:\.\/|\/)?((?:brand|visuals)\/[a-z0-9-]+\.png)["'\x60)]/g)) {
    if (references.has(path)) onReference(path);
  }
}

const origin = 'https://preview.invalid';
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";

// Route only this page's in-memory files. No filesystem server, user session,
// network fallback, service worker, or evaluation of JSX in the Node worker.
export async function openPreview(browser, { viewport, bundle, css, locale, assets, app }) {
  const requested = locale === 'en' ? 'en' : 'zh-CN';
  const lang = app?.entryLocale ?? requested;
  const url = app ? new URL(app.route, origin).href : origin + '/?lang=' + lang;
  assert(new URL(url).origin === origin, 'Invalid preview origin.');
  const context = await browser.newContext({ viewport, locale: lang, offline: true, serviceWorkers: 'block',
    acceptDownloads: false, reducedMotion: 'reduce' });
  const errors = [];
  // A non-yielding component must not leave browser-side evaluations pending.
  const watchdog = setTimeout(() => { void context.close({ reason: 'React preview timed out' }).catch(() => {}); }, 45_000);
  watchdog.unref();
  context.once('close', () => clearTimeout(watchdog));
  try {
    const records = app?.openRecords?.();
    if (records) context.once('close', () => records.close());
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', route => {
      const request = route.request();
      const link = new URL(request.url());
      if (link.origin !== origin) return route.abort();
      if (records && link.pathname === '/.appfoundry/records' && request.resourceType() === 'fetch') {
        let data;
        if (request.method() === 'POST') {
          const body = request.postData();
          if (!body || body.length > 2048) return route.abort();
          try { data = JSON.parse(body); } catch { return route.abort(); }
          if (!data || typeof data !== 'object') return route.abort();
        } else if (request.method() !== 'GET') return route.abort();
        const json = records.request(app.actor, data);
        return route.fulfill({ status: json.status, json, headers: { 'Cache-Control': 'no-store' } });
      }
      if (request.method() !== 'GET') return route.abort();
      if (request.resourceType() === 'document' && (app ? app.allows(link) : request.url() === url)) {
        const policy = records ? csp + "; connect-src 'self'" : csp;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: { 'Content-Security-Policy': policy },
          body: '<!doctype html><html lang="' + lang + '"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/theme.css"><body><div id="root"></div><script src="/app.js"></script></body></html>' });
      }
      if (link.pathname === '/app.js' && request.resourceType() === 'script') return route.fulfill({ contentType: 'text/javascript', body: bundle });
      if (link.pathname === '/theme.css') return route.fulfill({ contentType: 'text/css', body: css });
      const asset = assets.get(link.pathname.slice(1));
      if (asset && request.resourceType() === 'image') return route.fulfill({ contentType: 'image/png', body: asset });
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => { if (!errors.length) errors.push(error.message); });
    context.on('page', child => { if (child !== page) void child.close().catch(() => {}); });
    function check() { assert(!errors.length, 'React preview failed: ' + errors[0]); }
    async function load() {
      await page.goto(url, { waitUntil: 'load', timeout: 7000 });
      await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 5000 }).catch(error => { check(); throw error; });
      await app?.enter?.(page, requested);
      check();
    }
    return { context, page, load, check, readRecords: records?.readRecords,
      get writes() { return records?.writes; } };
  } catch (error) {
    await context.close();
    throw error;
  }
}
