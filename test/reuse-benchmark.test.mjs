import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assemble, digest } from '../benchmarks/reuse/contract.mjs';
import { checks } from '../benchmarks/reuse/criteria.mjs';
import { order } from '../benchmarks/reuse/generate.mjs';
import { comparison } from '../benchmarks/reuse/report.mjs';
import { validateChecks, verify } from '../benchmarks/reuse/verify.mjs';
import { runtimeLock } from '../benchmarks/reuse/runtime.mjs';

async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'reuse-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('paired trials freeze identical business cases and expose only the chosen integration', async t => {
  const root = await temp(t);
  for (const market of ['tob', 'toc']) {
    const on = join(root, market + '-on');
    const off = join(root, market + '-off');
    const kit = await assemble(on, market, true);
    const custom = await assemble(off, market, false);
    assert.equal(kit.specHash, custom.specHash);
    assert(kit.spec.includes((market === 'tob' ? 'members.organization_id' : 'follows.author_id') + ' is principal.ownerId'));
    assert(kit.spec.includes('UTF-8 token string'));
    assert.equal(kit.caseHash, custom.caseHash);
    assert(kit.prompt.startsWith(custom.spec));
    assert(!custom.prompt.includes('appfoundry-kit'));
    assert(!(await readdir(off)).includes('appfoundry-kit'));
    const cases = JSON.parse(await readFile(join(on, 'cases.json')));
    assert.deepEqual(cases, JSON.parse(await readFile(join(off, 'cases.json'))));
    assert(cases.scenarios.some(s => s.input.event === (market === 'tob' ? 'removed-member-link' : 'switched-account-link')));
    for (const file of kit.files) {
      assert(!kit.prompt.includes((await readFile(join(on, file), 'utf8')).trim()));
    }
    const manifest = JSON.parse(await readFile(join(on, '.appfoundry/modules.json')));
    assert.equal(manifest.migrations.length, 2);
    for (const { file, sha256 } of manifest.migrations) assert.equal(sha256, digest(await readFile(join(on, file))));
    const evidence = [...Object.values(checks), ...cases.scenarios.map(s => 'HTTP ' + s.input.event)];
    validateChecks({ passed: evidence, failures: [] }, cases.scenarios);
    assert.throws(() => validateChecks({ passed: evidence.slice(1), failures: [] }, cases.scenarios), /Incomplete/);
    assert.throws(() => validateChecks({ passed: evidence, failures: [{ name: evidence[0] }] }, cases.scenarios), /duplicate/);
  }
});

test('verification stops on changed kit bytes before running any submission', async t => {
  const root = await temp(t);
  const dir = join(root, 'tob-on/0');
  const plan = await assemble(dir, 'tob', true);
  await writeFile(join(dir, 'generation.json'), JSON.stringify({
    id: 'tob-on', index: 0, contract: 2, specHash: plan.specHash, promptHash: digest(plan.prompt), caseHash: plan.caseHash,
  }));
  await writeFile(join(dir, 'appfoundry-kit/v1/share-link.sql'), 'select 1;');
  await assert.rejects(verify(root, 'tob-on', 0), /Changed appfoundry-kit/);
});

test('paired totals include failed attempts and count cached input only once', () => {
  const row = (id, index, failures = []) => ({
    id, index, model: { model: 'test' }, protocol: 23, specHash: id.slice(0, 3), caseHash: 'cases', promptHash: id,
    modelMs: 200, assemblyMs: 3, usage: [{ input_tokens: 500, cached_input_tokens: 400, output_tokens: 50 }],
    sources: { server: { bytes: 120 } }, check: { suiteHash: 'checks', imageId: 'image', ms: 20, failures },
  });
  const items = [row(order[0], 0, ['access']), row(order[0], 1), ...order.slice(1).map(id => row(id, 0))];
  const { totals, cache } = comparison(items);
  assert.deepEqual(cache.on, { cache_hit_rate: 0.8, uncached_input_tokens: 300, resumed: 0 });
  assert.deepEqual(totals.on, { trials: 2, firstPassed: 1, finalPassed: 2, repairs: 1, modelMs: 600,
    assemblyMs: 9, checkMs: 60, input: 1500, cachedInput: 1200, output: 150, tokens: 1650, sourceBytes: 240 });
  assert.equal(totals.off.tokens, 1100);
  assert.equal(comparison(items.slice(-2), 'toc').totals.on.trials, 1);
  assert.throws(() => comparison(items.slice(-1), 'toc'), /Missing trial/);
  for (const changes of [{ usage: [] }, { caseHash: 'different' }, { specHash: 'different' }, { index: 2 }]) {
    assert.throws(() => comparison([...items.slice(0, -1), { ...items.at(-1), ...changes }]));
  }
  assert.throws(() => comparison(items.slice(0, -1)), /Missing trial/);
  assert.throws(() => comparison([...items, row(order[0], 2)]), /after acceptance/);
});

test('runtime uses only the locked browser, UI, database and build dependencies', async () => {
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url)));
  const runtime = runtimeLock(lock);
  for (const name of ['@esbuild/linux-arm64', '@esbuild/linux-x64', 'playwright-core', 'scheduler']) {
    const path = 'node_modules/' + name;
    assert(runtime.packages[path]?.integrity);
    assert.deepEqual(runtime.packages[path], lock.packages[path]);
  }
  assert(!runtime.packages['node_modules/vite']);
  delete lock.packages['node_modules/scheduler'];
  assert.throws(() => runtimeLock(lock), /Missing locked dependency/);
});
