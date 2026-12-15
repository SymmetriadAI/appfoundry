import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { bindingsFor, bundledSources, sealModules, verifyModules } from '../lib/module-handoff.mjs';
import { prepareStageContext } from '../lib/stage-context.mjs';
import { freezePackages } from '../test-support/package-fixture.mjs';

test('contracts select server and SQL independently and require deployment and runtime imports', async t => {
  const { root, run, manifest, plan } = await freezePackages(t, 'tob', ({ id }) => {
    if (id === 'share-link') return { source: 'bundled', migrationEntry: 'deploy.mjs' };
    if (id === 'billing') return { source: 'bundled' };
    return {};
  });
  const { metadata } = await prepareStageContext({ stage: 'contracts', cwd: root, run });
  const link = metadata.modulePlan.modules.find(m => m.id === 'share-link');
  assert.ok(link.reuse.requiresMigration);
  assert.match(metadata.moduleHandoff, /applyMigrations/);
  assert.match(metadata.bundledSources['appfoundry-kit/v1/share-link.mjs'], /openRecipientLink/);
  assert.deepEqual(manifest.migrations.map(m => m.file), ['appfoundry-kit/v1/share-link.sql']);
  assert.deepEqual(Object.keys(plan.kitMutations), ['billing', 'share-link']);
  assert.equal(manifest.files.length, 6);
  const write = (name, body) => writeFile(join(root, name), body);
  await write('service.mjs', "export { startSubscription } from './appfoundry-kit/v1/billing.mjs';");
  await write('deploy.mjs', "import { applyMigrations } from './appfoundry-kit/v1/postgres.mjs';");
  await assert.rejects(verifyModules(root, run, true), /must use/);
  await write('service.mjs', "export { startSubscription } from './appfoundry-kit/v1/billing.mjs';" +
    "export { openRecipientLink } from './appfoundry-kit/v1/share-link.mjs';");
  await assert.rejects(verifyModules(root, run, true), /must use/);
  await write('deploy.mjs', "export { applyMigrations } from './appfoundry-kit/v1/postgres.mjs';");
  assert.deepEqual((await verifyModules(root, run, true)).slice(1), manifest.files);
});

test('selection cannot add a module, unknown file or test-only deployment entry', async t => {
  const { run, manifest } = await freezePackages(t, 'toc', () => ({}));
  assert.deepEqual(manifest.files, []);
  assert.equal(manifest.migrations, undefined);
  const bind = change => bindingsFor(run, manifest.bindings.map(b => b.id === 'storage' ? { ...b, ...change } : b));
  for (const parts of [['../../package.json'], ['policy', 'policy'], 'policy', null]) assert.throws(() => bind({ parts }), /parts/);
  assert.throws(() => bind({ part: ['ui'] }), /Unknown binding field/);
  assert.throws(() => bind({ parts: ['migration'], migrationEntry: 'tests/migrate.js' }), /migration entry/);
  assert.throws(() => bind({ id: 'organization' }), /Missing module/);
  const legacy = { ...run, protocolVersion: 22 };
  assert.ok(!Object.keys(await bundledSources(legacy)).some(file => file.includes('share-link')));
  assert.throws(() => bindingsFor(legacy, manifest.bindings.map(b => ({ ...b, parts: ['migration'] }))), /protocol 23/);
});

test('a conflicting companion file blocks installation before writing any package sources', async t => {
  const { root, run, manifest } = await freezePackages(t, 'toc', () => ({}));
  const kit = join(root, 'appfoundry-kit/v1');
  await mkdir(kit, { recursive: true });
  await writeFile(join(kit, 'storage.policy.sql'), 'select current_user');
  const moduleBindings = manifest.bindings.map(b => b.id === 'storage' ?
    { ...b, source: 'bundled', parts: ['policy'] } : b);
  await assert.rejects(sealModules(root, run, { architecture: { moduleBindings }, acceptance: { cases: [] } }),
    /Refusing to overwrite/);
  assert.deepEqual(await readdir(kit), ['storage.policy.sql']);
});
