import { usesScenarios } from './scenario-schema.mjs';
import { catalog, serverKit } from './modules/index.mjs';
import { assert, describes } from './stage-files.mjs';
import { isRepositoryFile } from './stage-ui.mjs';

export const kit = 'appfoundry-kit/v1/';
export const serverFile = id => kit + id + '.mjs';
export const uiFile = id => kit + id + '.ui.mjs';
export const testFile = id => kit + id + '.check.mjs';
export const migrationRunner = kit + 'postgres.mjs';
export const hasModules = run => run.protocolVersion >= 12 && Boolean(run.modulePlan?.modules.length);

export function requireKit(run, id) {
  const server = serverKit(id, run.protocolVersion);
  assert(server, 'No bundled kit for module ' + id);
  return server;
}

function production(path) {
  return isRepositoryFile(path) &&
    !/^(?:appfoundry-kit|\.appfoundry)\/|(?:^|\/)(?:__tests__|tests?|e2e|fixtures?|node_modules)\/|\.(?:test|spec|d)\.|\.(?:md|json|txt|png|ya?ml|css)$/i.test(path);
}

function resolveBinding(run, module, binding, surfaces) {
  const { id, source, entry, reason } = binding;
  assert(module && ['existing', 'package', 'bundled', 'custom'].includes(source) &&
    describes(reason) && production(entry), 'Invalid production module binding: ' + id);
  const server = source === 'bundled' && requireKit(run, id);
  const result = { id, source, entry, reason };
  if (!(run.protocolVersion >= 23)) {
    assert(binding.parts === undefined, 'Module parts require protocol 23');
    return result;
  }

  // Only trusted capabilities offered in the approved plan are selectable.
  const keys = ['id', 'source', 'entry', 'reason', 'parts', 'uiEntry', 'migrationEntry'];
  assert(Object.keys(binding).every(key => keys.includes(key)), 'Unknown binding field for ' + id);
  assert(!server || module.reuse?.server, 'Server was not offered for ' + id);
  const { parts: requested = [] } = binding;
  const available = module.reuse?.parts ?? {};
  assert(Array.isArray(requested) && new Set(requested).size === requested.length &&
    requested.every(part => typeof part === 'string' && Object.hasOwn(available, part) &&
      Object.hasOwn(catalog.byId[id].parts, part)), 'Unsupported or duplicate parts for ' + id);
  const parts = new Set(requested);
  if (parts.has('policy') || server?.requiresMigration) parts.add('migration');
  if (parts.has('migration')) {
    assert(available.migration, 'Migration was not offered for ' + id);
    const target = binding.migrationEntry ?? entry;
    assert(production(target), 'Invalid migration entry for ' + id);
    result.migrationEntry = target;
  } else assert(binding.migrationEntry === undefined, 'Unused migration entry for ' + id);
  if (parts.has('adapter')) assert(usesScenarios(run), 'Module adapters require executable scenarios');
  if (parts.has('ui')) {
    assert(module.cases.some(c => c.platform === 'web') && production(binding.uiEntry) &&
      (!surfaces || surfaces.some(s => s.platform === 'web' && s.entryFile === binding.uiEntry)),
    'uiEntry must name the approved Web surface for ' + id);
    result.uiEntry = binding.uiEntry;
  } else assert(binding.uiEntry === undefined, 'Unused UI entry for ' + id);
  if (parts.size) result.parts = Object.keys(available).filter(part => parts.has(part));
  return result;
}

export function bindingsFor(run, bindings, surfaces) {
  const modules = run.modulePlan.modules;
  assert(Array.isArray(bindings) && new Set(bindings.map(b => b?.id)).size === bindings.length,
    'Provide distinct moduleBindings for selected business modules.');
  for (const mod of modules) assert(bindings.some(b => b?.id === mod.id), 'Missing module binding: ' + mod.id);
  return bindings.map(binding => resolveBinding(run, modules.find(m => m.id === binding?.id), binding ?? {}, surfaces));
}

export function bundled(run, bindings) {
  return run.modulePlan.modules.filter(m => bindings.some(b => b.id === m.id && b.source === 'bundled')).map(m => m.id);
}

export function serverFiles(run, ids) {
  return ids.flatMap(id => {
    const { assets } = requireKit(run, id);
    // v12–22 froze companion SQL unconditionally. Keep those file lists intact.
    const retained = assets.filter(file => !(run.protocolVersion >= 23 && file === id + '.sql'));
    return [serverFile(id), testFile(id), ...retained.map(name => kit + name)];
  });
}

export function packageFiles(run, bindings) {
  const files = new Set(serverFiles(run, bundled(run, bindings)));
  const migrations = [];
  const byId = new Map(bindings.map(binding => [binding.id, binding]));
  for (const id of run.modulePlan.waves.flat()) {
    const { parts = [] } = byId.get(id);
    if (parts.includes('adapter')) files.add(kit + 'http.adapter.mjs');
    if (parts.includes('ui')) files.add(kit + 'form.ui.mjs').add(uiFile(id));
    if (parts.includes('migration')) migrations.push(kit + id + '.sql');
    if (parts.includes('policy')) migrations.push(kit + id + '.policy.sql');
  }
  if (migrations.length) files.add(migrationRunner);
  for (const file of migrations) files.add(file);
  return { files: [...files], migrations };
}

export function kitMutations(run, bindings) {
  if (!hasModules(run)) return {};
  return Object.fromEntries(bundled(run, bindings).map(id => [id, requireKit(run, id).mutation]));
}

export function httpAdapters(run, bindings) {
  if (!(run.protocolVersion >= 23) || !hasModules(run)) return {};
  const selected = bindings.filter(b => b.parts?.includes('adapter'));
  return Object.fromEntries(selected.map(({ id }) => [id, {
    ...catalog.byId[id].parts.adapter, 'authority-inherited': 'changed:authority',
  }]));
}
