import { lstat, readFile, mkdir, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { assert, fingerprint, readJSON, replaceWorkerOutput, within } from './stage-files.mjs';
import { assertEntryImports } from './stage-ui.mjs';
import { serverKit } from './modules/index.mjs';
import {
  bindingsFor, bundled, hasModules, kit, migrationRunner, packageFiles, requireKit, serverFile, serverFiles, testFile, uiFile,
} from './module-packages.mjs';
export { bindingsFor, hasModules };

export const moduleManifest = '.appfoundry/modules.json';
const bindingFormat = '[{id,source:"existing"|"bundled"|"package"|"custom",entry,reason}]';
export const moduleContract = 'Declare moduleBindings in architecture.json, one per selected ID: ' + bindingFormat + '. Use the existing implementation first. For compatible JS/TS select bundled only when the source is listed in bundledSources. Import its named exports in the real production entry. The worker supplies appfoundry-kit/v1/<id>.mjs and any listed companion files at freeze. For bundled bindings use the exact types, identifiers and authorization boundary in bundledSources. Document any mapping from product concepts to these values in INTERFACES.md. Otherwise name the actual library or explain why a custom implementation is necessary. entry is a repository-relative application source file, never a test. Keep authentication and payment authority server-side. The worker appends the indicated module security cases to acceptance.json. Do not write those cases or kit files yourself.';

export const moduleImplementation = 'Read .appfoundry/modules.json. Implement selected modules in waves within your owned paths. Use real integrations with the confirmed ownership model. Keep SDKs and lockfiles compatible with the incumbent stack. Supply additive migrations, policies, local setup, test data and named environment variables only where needed. No live credentials. Do not edit appfoundry-kit. Cover each module case ID from acceptance.json in a registered project test against the actual application with independent state assertions. The supplied helper checks alone are insufficient. Document actual provider setup and any untested hosted behaviors at handoff.';

const uiGuide = ' For compatible React Web surfaces, select ui and set uiEntry to the corresponding architecture.uiSurfaces entryFile. Render the named export from appfoundry-kit/v1/<id>.ui.mjs there or in an imported component. Supply localized labels including busy, error and success, a theme className and async callbacks that reject on failure. Preserve the approved prototype and use server-authorized operations.';
const adapterGuide = ' Select adapter only for real loopback HTTP integration tests with 2xx success, empty 401/403/404/410 denials, empty 400/409/422 rejections, no error cookies or resource metadata. Provide openModule in tests/appfoundry/backend.mjs as instructed by scenarioAdapters. Other implementations retain the default open() path.';
export const packageContract = uiGuide + adapterGuide + ' Prefer working project integrations first, then compatible mature SDKs (reuse.peer) and registered implementations before custom code. For each binding, select compatible reuse.parts via parts:[...] alongside any source and explain choices in reason. The server maps to source=bundled. The optional part IDs are migration, policy, ui and adapter. Omit parts for an incumbent solution. Do not add features. policy also selects migration. A server marked requiresMigration selects migration. For PostgreSQL declare migrationEntry (defaults to entry), a real deployment source importing applyMigrations from appfoundry-kit/v1/postgres.mjs. Use a transaction callback, select policy only for the stated authorization model. Keep a non-owner read role and verify the identity and live scope in withScope. Do not run migrations against user databases. Use approved SDKs via the project lockfile.';
export const packageImplementation = uiGuide + adapterGuide + ' Check binding.parts and the ordered migrations in modules.json. Connect every selected part. Apply migrations only in isolated test setup and document an explicit deployment command, transaction boundary, role grants, storage bucket policy and rollback plan where applicable. Test with restricted runtime roles. Never use service credentials in UI code.';

const kitSource = file => readFile(new URL('./kits/v1/' + file.slice(kit.length), import.meta.url));

// Contract authors run before the kit is installed. Use the same source bytes
// at both stages so the API and schema can target the actual adapter contract.
export async function bundledSources(run) {
  const ids = run.modulePlan.modules.map(m => m.id).filter(id => serverKit(id, run.protocolVersion));
  const files = serverFiles(run, ids).filter(file => !file.endsWith('.check.mjs'));
  return Object.fromEntries(await Promise.all(files.map(async file => [file, (await kitSource(file)).toString('utf8')])));
}

async function install(cwd, files) {
  if (!files.length) return;
  for (const part of ['appfoundry-kit', 'appfoundry-kit/v1']) {
    await mkdir(resolve(cwd, part)).catch(error => { if (error.code !== 'EEXIST') throw error; });
    await within(cwd, part, { directory: true });
  }
  // Check the complete selection before writing. An incremental project may
  // already own a later file in the package, including a companion migration.
  const pending = [];
  for (const file of files) {
    const bytes = await kitSource(file);
    try { await lstat(resolve(cwd, file)); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      pending.push({ file, bytes });
      continue;
    }
    assert(bytes.equals(await readFile(await within(cwd, file))),
      'Refusing to overwrite a different module version at ' + file);
  }
  for (const { file, bytes } of pending) await writeFile(resolve(cwd, file), bytes, { flag: 'wx' });
}

async function packageRecord(cwd, run, bindings, installFiles) {
  const { files, migrations } = packageFiles(run, bindings);
  if (installFiles) await install(cwd, files);
  if (!migrations.length) return { files };
  const hashes = await fingerprint(cwd, migrations);
  return { files, migrations: migrations.map(file => ({ file, sha256: hashes.get(file) })) };
}

const boundaries = {
  tob: 'Check that the action cannot affect another organization or business account.',
  toc: 'Check that a different personal account cannot inherit the actor’s authority.',
  auto: 'Check the approved actor and resource boundary.',
};

export async function sealModules(cwd, run, plan) {
  const approved = run.modulePlan;
  const bindings = bindingsFor(run, plan.architecture.moduleBindings, plan.architecture.uiSurfaces ?? []);
  const cases = plan.acceptance.cases;
  for (const mod of approved.modules) {
    for (const { id, market, ...target } of mod.cases) {
      const prior = cases.findIndex(c => c.id === id);
      const item = { id, kind: 'security', ...target, appfoundryModule: mod.id, market,
        steps: [mod.test, boundaries[market], ...(approved.market === 'mixed' ?
          ['Ensure a shared identity cannot transfer privileges between business and personal contexts.'] : [])], expected: 'Assert the agreed authorization and persisted effects for ' + target.featureIds.join(', ') + '.' };
      if (prior !== -1) {
        assert(cases[prior].appfoundryModule === mod.id, 'Reserved module case ID: ' + id);
        cases[prior] = item;
      } else cases.push(item);
    }
  }
  const manifest = { ...approved, bindings, ...await packageRecord(cwd, run, bindings, true) };
  await replaceWorkerOutput(cwd, moduleManifest, JSON.stringify(manifest, null, 2) + '\n');
  await replaceWorkerOutput(cwd, '.appfoundry/acceptance.json', JSON.stringify(plan.acceptance, null, 2) + '\n');
  return [moduleManifest, ...manifest.files];
}

export async function verifyModules(cwd, run, checks) {
  const { bindings, files, migrations, ...approved } = await readJSON(cwd, moduleManifest);
  assert(isDeepStrictEqual(approved, run.modulePlan), 'Module plan differs from the confirmed scope.');
  const validated = bindingsFor(run, bindings);
  const required = await packageRecord(cwd, run, validated, false);
  assert(isDeepStrictEqual(validated, bindings) && isDeepStrictEqual(files, required.files) &&
    isDeepStrictEqual(migrations, required.migrations), 'Module files do not match selected bindings.');
  if (checks) {
    for (const binding of validated) {
      await within(cwd, binding.entry);
      if (binding.source === 'bundled') {
        await assertEntryImports(cwd, { entryFile: binding.entry }, '.', [serverFile(binding.id)], true);
      }
      if (binding.uiEntry) {
        await assertEntryImports(cwd, { entryFile: binding.uiEntry }, '.', [uiFile(binding.id)], true);
      }
      if (binding.migrationEntry) {
        await assertEntryImports(cwd, { entryFile: binding.migrationEntry }, '.', [migrationRunner], true);
      }
    }
  }
  return [moduleManifest, ...files];
}

export async function moduleTests(cwd, run) {
  if (!hasModules(run)) return [];
  const { bindings } = await readJSON(cwd, moduleManifest);
  const ids = bundled(run, bindings);
  return ids.map(id => {
    requireKit(run, id);
    return { id: 'kit-' + id, kind: 'module', cwd: '.', file: testFile(id) };
  });
}
