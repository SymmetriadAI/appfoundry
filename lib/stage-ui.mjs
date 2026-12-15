import { transform as transformModule } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { usesWebTasks } from './catalog.mjs';
import { productSlices } from './product-slices.mjs';
import { usesReactPrototype } from './react-prototype.mjs';
import { planReactHandoff, verifyReactCopies } from './react-handoff.mjs';
import { MAX_STAGE_IMAGE_BYTES, assert, describes, fileExists, isRecord, paths, readJSON, within, work } from './stage-files.mjs';

const platforms = new Set(['web', 'mobile']);
const surfaceTypes = new Set(['product', 'landing']);
const librarySources = new Set(['shadcn', 'package', 'existing']);
const invalidPathSegments = new Set(['.', '..', '.git', 'node_modules']);
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const localModule = /^(?:\.\.?\/|@\/|~\/|#)/;

export function isRepositoryFile(path) {
  return describes(path) && path === path.trim() && !/[\p{Cc}\\:*?]/u.test(path)
    && path.split('/').every((part) => part && !invalidPathSegments.has(part.toLowerCase()));
}

function surfaceKey({ platform, surface }) {
  return `${platform}:${surface}`;
}

export function validateSurfacePages(catalog, run) {
  if ((run.protocolVersion ?? 1) < 4) return;
  assert(Array.isArray(catalog?.pages), 'UI surfaces require a pages array.');
  for (const page of catalog.pages) {
    assert(isRecord(page) && platforms.has(page.platform) && surfaceTypes.has(page.surface),
      `Page ${page?.id ?? '(unknown)'} needs a product or landing surface.`);
    assert(page.surface !== 'landing' || page.platform === 'web',
      `Landing page ${page.id} must target the web platform.`);
  }
  if (run.protocolVersion >= 29 && usesReactPrototype(run)) productSlices(catalog.pages, run.mode === 'new');
}

function validateLibrary(library, key, mode) {
  assert(isRecord(library) && describes(library.name) && librarySources.has(library.source),
    `UI surface ${key} needs a named component library and a valid source.`);
  assert(isRepositoryFile(library.usageFile),
    `Component library for ${key} needs a repository-relative usageFile.`);
  if (library.source !== 'shadcn' || library.configFile !== undefined) {
    assert(isRepositoryFile(library.configFile), `Component library for ${key} needs a repository-relative configFile.`);
  }
  assert(describes(library.module) && library.module === library.module.trim()
    && !/[\p{Cc}\\:'"]/u.test(library.module),
    `Component library for ${key} needs an import module.`);
  const modulePath = /^\.\.?\//.test(library.module)
    ? posix.join(posix.dirname(library.usageFile), library.module) : library.module;
  assert(isRepositoryFile(modulePath), `Component module for ${key} must stay in the worktree.`);
  if (library.componentFile !== undefined) {
    assert(isRepositoryFile(library.componentFile), `Component library for ${key} needs a repository-relative componentFile.`);
  }
  if (library.source === 'shadcn') {
    assert(library.configFile !== undefined || library.componentFile !== undefined,
      `shadcn/ui for ${key} needs components.json or an explicit componentFile.`);
    assert(library.configFile === undefined || posix.basename(library.configFile) === 'components.json',
      `shadcn/ui for ${key} must reference its components.json configuration when one is provided.`);
  }
  if (library.source === 'package') {
    const module = library.module;
    const subpath = module.slice(library.name.length + 1);
    assert(packageName.test(library.name) && (module === library.name
      || (module.startsWith(library.name + '/') && isRepositoryFile(subpath))),
      `Component library for ${key} must import the declared package or one of its subpaths.`);
    assert(posix.basename(library.configFile) === 'package.json',
      `Packaged component library for ${key} must reference its package.json manifest.`);
  }
  if (library.source === 'existing') {
    assert(mode === 'incremental' && localModule.test(library.module),
      `Existing component library for ${key} must reuse a local module in an incremental run.`);
  }
}

export function validateSurfacePlan(catalog, architecture, run) {
  if ((run.protocolVersion ?? 1) < 4) return [];
  validateSurfacePages(catalog, run);
  assert(Array.isArray(architecture?.uiSurfaces), 'architecture.json needs a uiSurfaces array.');
  const catalogSurfaces = new Set(catalog.pages.map(surfaceKey));
  const selected = new Set(run.platforms);
  const required = new Set(catalog.pages.filter((page) => selected.has(page.platform)).map(surfaceKey));
  const entries = new Set();
  const planned = new Set();

  for (const entry of architecture.uiSurfaces) {
    assert(isRecord(entry) && platforms.has(entry.platform) && surfaceTypes.has(entry.surface),
      'Each planned UI surface needs a valid platform and surface.');
    const key = surfaceKey(entry);
    assert(catalogSurfaces.has(key), `UI surface ${key} has no corresponding page in pages.json.`);
    assert(!planned.has(key), `Duplicate UI surface ${key} in architecture.json. Use a single shared entryFile for all pages with that platform and surface.`);
    planned.add(key);
    assert(isRepositoryFile(entry.entryFile), `UI surface ${key} needs a repository-relative entryFile.`);
    if (entry.tokenSource !== undefined && run.protocolVersion >= 8) {
      assert(entry.platform === 'web' && isRepositoryFile(entry.tokenSource) && entry.tokenSource.endsWith('.css'),
        `UI surface ${key} tokenSource must be a repository-relative CSS file on Web.`);
    }
    const entryKey = `${entry.platform}:${entry.entryFile.normalize('NFC').toLowerCase()}`;
    assert(!entries.has(entryKey), `Product and landing UI surfaces on ${entry.platform} need distinct entry files.`);
    entries.add(entryKey);
    if (entry.componentLibrary !== undefined) validateLibrary(entry.componentLibrary, key, run.mode);
  }
  for (const key of required) {
    assert(planned.has(key), `architecture.json is missing UI surface ${key}.`);
  }
  return architecture.uiSurfaces.filter((entry) => selected.has(entry.platform));
}

const commentsAndStrings = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/;
const staticImport = /(?<![\w$.])import\s+(?!\s*type\b)(?<binding>[\w$*{},\s]+?)\s+from\s*(?<quote>['"])(?<specifier>[^'"\r\n]+)\k<quote>/;
const runtimeImport = /(?<![\w$.])(?:import|require)\s*\(\s*(?<callQuote>['"])(?<callSpecifier>[^'"\r\n]+)\k<callQuote>\s*[,)]/;

function referencesModule(source, expected) {
  // The build resolves the import. Here the source must contain an actual import rather than prose or type-only evidence.
  const pattern = new RegExp([commentsAndStrings.source, staticImport.source, runtimeImport.source].join('|'), 'g');
  for (const { groups } of source.matchAll(pattern)) {
    if (groups.callSpecifier === expected) return true;
    if (groups.specifier === expected) {
      const binding = groups.binding.trim();
      if (!binding.startsWith('{')) return true;
      if (binding.slice(1, -1).split(',').some((part) => part.trim() && !/^type\s/.test(part.trim()))) return true;
    }
  }
  return false;
}

async function validateShadcnSource(cwd, library) {
  const config = library.configFile ? await readJSON(cwd, library.configFile) : null;
  const alias = [config?.aliases?.ui, config?.aliases?.components].find(describes);
  assert(!library.configFile || alias, `shadcn configuration ${library.configFile} needs a UI or components alias.`);
  const { module } = library;
  const relative = /^\.\.?\//.test(module);
  assert(relative || (alias ? module === alias || module.startsWith(alias + '/') : localModule.test(module)),
    `shadcn usage ${module} must reference a local component or configured UI alias.`);
  if (library.componentFile) {
    await within(cwd, library.componentFile);
    return;
  }

  const roots = [];
  if (relative) roots.push(posix.join(posix.dirname(library.usageFile), module));
  if (/^[@~]\//.test(module)) {
    const directory = posix.dirname(library.configFile);
    roots.push(posix.join(directory, module.slice(2)), posix.join(directory, 'src', module.slice(2)));
  }
  // Unfamiliar aliases are resolved by the target framework's build and can also name a componentFile explicitly.
  if (!roots.length) return;
  const suffixes = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];
  for (const root of roots) {
    assert(isRepositoryFile(root), `shadcn component ${module} must stay in the worktree.`);
    for (const suffix of suffixes) {
      const candidate = root + suffix;
      if (await fileExists(cwd, candidate)) {
        await within(cwd, candidate);
        return;
      }
    }
  }
  throw new Error(`shadcn component ${module} is missing from the worktree. Supply its componentFile for a custom alias.`);
}

async function validateLibraryFiles(cwd, library) {
  if (library.source === 'shadcn') await validateShadcnSource(cwd, library);
  if (library.source === 'existing') await within(cwd, library.configFile);
  if (library.source === 'package') {
    const manifest = await readJSON(cwd, library.configFile);
    const declaresPackage = ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies'].some((field) =>
      isRecord(manifest?.[field]) && Object.hasOwn(manifest[field], library.name) && describes(manifest[field][library.name]));
    assert(declaresPackage, `Component package ${library.name} is not declared in ${library.configFile}.`);
  }
  if (library.source !== 'shadcn' && library.componentFile) await within(cwd, library.componentFile);
  const file = await within(cwd, library.usageFile);
  assert(referencesModule(await readFile(file, 'utf8'), library.module),
    `${library.usageFile} must import ${library.module} to demonstrate component library use.`);
}

const moduleSuffixes = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'];

function styleDependencies(file, source, components = false) {
  if (file.endsWith('.css')) {
    const imports = /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)|"([^"]+)"|'([^']+)')/gi;
    return [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(imports)].map(([, a, b, c, d, e]) => a ?? b ?? c ?? d ?? e);
  }
  if (/\.html?$/.test(file)) {
    const refs = [];
    const html = source.replace(/<!--[\s\S]*?-->/g, '');
    const tags = /<link\b([^>]*)>|<(script|style)\b([^>]*)>([\s\S]*?)<\/\2\s*>/gi;
    for (const [, link, name, attributes, content] of html.matchAll(tags)) {
      const attrs = new Map([...(link ?? attributes).matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
        .map(([, name, a, b, c]) => [name.toLowerCase(), a ?? b ?? c]));
      if (link !== undefined && attrs.get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet') && attrs.has('href')) refs.push(attrs.get('href'));
      if (name?.toLowerCase() === 'style') refs.push(...styleDependencies('inline.css', content));
      if (name?.toLowerCase() === 'script') {
        if (attrs.has('src')) refs.push(attrs.get('src'));
        else if (attrs.get('type') === 'module') refs.push(...styleDependencies('inline.mjs', content, components));
      }
    }
    return refs;
  }
  const sideEffect = /(?<![\w$.])import\s*["'](?<side>[^"'\r\n]+)["']/;
  const reExport = /(?<![\w$.])export\s+(?:\*|\{[^}]*\})\s+from\s*["'](?<reexport>[^"'\r\n]+)["']/;
  const sourcePattern = new RegExp([commentsAndStrings.source, sideEffect.source,
    reExport.source, staticImport.source, runtimeImport.source].join('|'), 'g');
  return [...source.matchAll(sourcePattern)].map(({ groups }) => (components ? undefined : groups.side) ?? groups.reexport ?? groups.specifier ?? groups.callSpecifier).filter(Boolean);
}

export class ReactEntryError extends Error {}

export async function assertEntryImports(cwd, entry, workspace = '.', required = [entry.tokenSource], businessModule = false) {
  const roots = [entry.entryFile];
  const components = businessModule || required.some(file => file.endsWith('.jsx'));
  // Next layouts and Pages Router app entries are loaded by convention.
  for (let dir = posix.dirname(entry.entryFile); !businessModule && !/\.html?$/.test(entry.entryFile) && dir !== '.'; dir = posix.dirname(dir)) {
    if (dir.split('/').includes('app')) roots.push(...moduleSuffixes.map(ext => posix.join(dir, 'layout' + ext)));
    if (posix.basename(dir) === 'pages') roots.push(...moduleSuffixes.map(ext => posix.join(dir, '_app' + ext)));
  }
  async function reaches(queue, wanted) {
    const seen = new Set();
    while (queue.length) {
      const file = queue.pop();
      if (seen.has(file) || !isRepositoryFile(file)) continue;
      seen.add(file);
      if (!await fileExists(cwd, file)) continue;
      wanted.delete(file);
      if (!wanted.size) return true;
      let source = await readFile(await within(cwd, file), 'utf8');
      if (components && /\.[cm]?[jt]sx?$/.test(file)) {
        // The TS transform discards unused and type-only bindings. An import
        // added next to an unrelated redraw must not count as a page mount.
        source = (await transformModule(source, { sourcefile: file, tsconfigRaw: {}, jsx: 'preserve',
          loader: /\.[cm]?ts$/.test(file) ? 'ts' : 'tsx', logLevel: 'silent' })).code;
      }
      for (const ref of styleDependencies(file, source, components)) {
        if (/\?(?:raw|url)(?:&|$)/.test(ref)) continue;
        const specifier = ref.split(/[?#]/)[0];
        const local = /^\.\.?\//.test(specifier) || /\.(?:html?|css)$/.test(file);
        let bases;
        if (specifier.startsWith('/') && !specifier.startsWith('//')) bases = [posix.join(workspace, specifier.slice(1))];
        else if (/^[@~]\//.test(specifier)) bases = [posix.join(workspace, specifier.slice(2)), posix.join(workspace, 'src', specifier.slice(2))];
        else if (local && specifier && !/^(?:\w+:|\/\/)/.test(specifier)) bases = [posix.join(posix.dirname(file), specifier)];
        else continue;
        for (const base of bases) {
          if (/\.(?:css|[cm]?jsx?|tsx?|html?|vue|svelte)$/.test(base)) queue.push(base);
          else if (!posix.extname(base)) queue.push(...moduleSuffixes.flatMap(ext => [base + ext, base + '/index' + ext]));
        }
      }
    }
    return false;
  }
  const missing = new Set(required);
  if (await reaches(roots, missing)) return;
  if (businessModule) throw new Error(entry.entryFile + ' must use the supplied module ' + required.join(', '));
  if (components) {
    throw new ReactEntryError(entry.entryFile + ' must import and render approved React pages: ' + [...missing].join(', ') +
      '. Use an explicit static import or literal import() per route. Glob and computed specifiers cannot be verified.');
  }
  // An unrelated HTML entry in a multi-page build cannot provide this surface's CSS.
  if (!/\.html?$/.test(entry.entryFile) && await reaches([posix.join(workspace, 'index.html')], new Set([entry.entryFile, entry.tokenSource]))) return;
  throw new Error(`${entry.entryFile} must load the declared tokenSource ${entry.tokenSource} through its entry, application layout or stylesheet imports.`);
}

export async function validateReactReuse(cwd, architecture, catalog, ownership, run) {
  const handoff = await planReactHandoff(cwd, architecture, catalog, ownership);
  const revisions = await verifyReactCopies(cwd, handoff, run);
  for (const entry of architecture.uiSurfaces.filter(item => item.platform === 'web')) {
    const modules = handoff.pages.filter(page => page.surface === entry.surface).map(page => page.file);
    if (run && usesWebTasks(run)) modules.push(handoff.adapter);
    for (const s of productSlices(catalog.pages)) {
      const id = entry.surface === 'landing' ? s.landing : s.product;
      const owner = handoff.pages.find(page => page.id === id);
      const view = handoff.copies.find(copy => copy.source === s.source);
      await assertEntryImports(cwd, { entryFile: owner.file }, handoff.workspace, [view.file]);
    }
    await assertEntryImports(cwd, entry, handoff.workspace, modules);
    await assertEntryImports(cwd, { ...entry, tokenSource: handoff.theme }, handoff.workspace);
  }
  return revisions;
}

export async function validateSurfaceImplementation(cwd, run) {
  if ((run.protocolVersion ?? 1) < 4) return;
  const [catalog, architecture] = await Promise.all([
    readJSON(cwd, paths.pages),
    readJSON(cwd, `${work}/architecture.json`),
  ]);
  if (run.protocolVersion >= 9) {
    const { cases } = await readJSON(cwd, work + '/acceptance.json');
    const { visualAssets = [] } = await readJSON(cwd, paths.prototypeIndex);
    for (const item of cases.flatMap(entry => entry.visualAssets ?? [])) {
      const asset = visualAssets.find(asset => asset.id === item.id);
      assert(asset, `Unknown approved visual ${item.id}.`);
      const [frozen, implemented] = await Promise.all([asset.path, item.file].map(async path =>
        readFile(await within(cwd, path, { maxBytes: MAX_STAGE_IMAGE_BYTES }))));
      assert(frozen.equals(implemented), `Shipped artwork ${item.file} differs from approved ${asset.id}.`);
    }
  }
  const selected = validateSurfacePlan(catalog, architecture, run);
  const revisions = usesReactPrototype(run) && await validateReactReuse(cwd, architecture, catalog,
    await readJSON(cwd, paths.implementation), run);
  for (const entry of selected) {
    await within(cwd, entry.entryFile);
    if (run.protocolVersion >= 8 && entry.tokenSource !== undefined) {
      await assertEntryImports(cwd, entry, architecture.targets?.find(target => target.platform === 'web')?.workspace);
    }
    if (entry.componentLibrary) await validateLibraryFiles(cwd, entry.componentLibrary);
  }
  return revisions;
}
