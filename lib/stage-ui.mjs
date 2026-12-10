import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { assert, describes, fileExists, isRecord, paths, readJSON, within, work } from './stage-files.mjs';

const platforms = new Set(['web', 'mobile']);
const surfaceTypes = new Set(['product', 'landing']);
const librarySources = new Set(['shadcn', 'package', 'existing']);
const invalidPathSegments = new Set(['.', '..', '.git', 'node_modules']);
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const localModule = /^(?:\.\.?\/|@\/|~\/|#)/;

function isRepositoryFile(path) {
  return describes(path) && path === path.trim() && !/[\x00-\x1f\x7f\\:*?]/.test(path)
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
    && !/[\x00-\x1f\x7f\\:'"]/.test(library.module),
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
  const changes = new Set(catalog.changedPageIds ?? []);
  const changedSurfaces = new Set(catalog.pages.filter((page) => changes.has(page.id)).map(surfaceKey));
  const required = new Set(catalog.pages.filter((page) => selected.has(page.platform)).map(surfaceKey));
  const entries = new Set();
  const planned = new Set();

  for (const entry of architecture.uiSurfaces) {
    assert(isRecord(entry) && platforms.has(entry.platform) && surfaceTypes.has(entry.surface),
      'Each planned UI surface needs a valid platform and surface.');
    const key = surfaceKey(entry);
    assert(catalogSurfaces.has(key), `UI surface ${key} has no corresponding page in pages.json.`);
    assert(!planned.has(key), `Duplicate UI surface ${key} in architecture.json.`);
    planned.add(key);
    assert(isRepositoryFile(entry.entryFile), `UI surface ${key} needs a repository-relative entryFile.`);
    const entryKey = `${entry.platform}:${entry.entryFile.normalize('NFC').toLowerCase()}`;
    assert(!entries.has(entryKey), `Product and landing UI surfaces on ${entry.platform} need distinct entry files.`);
    entries.add(entryKey);
    if (entry.surface === 'product' && required.has(key)
      && (run.mode !== 'incremental' || changedSurfaces.has(key))) {
      assert(entry.componentLibrary !== undefined, `Product UI surface ${key} needs a component library.`);
    }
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

export async function validateSurfaceImplementation(cwd, run) {
  if ((run.protocolVersion ?? 1) < 4) return;
  const [catalog, architecture] = await Promise.all([
    readJSON(cwd, paths.pages),
    readJSON(cwd, `${work}/architecture.json`),
  ]);
  const selected = validateSurfacePlan(catalog, architecture, run);
  for (const entry of selected) {
    await within(cwd, entry.entryFile);
    if (entry.componentLibrary) await validateLibraryFiles(cwd, entry.componentLibrary);
  }
}
