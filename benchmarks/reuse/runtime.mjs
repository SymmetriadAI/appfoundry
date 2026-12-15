import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCheckRunner } from '../../lib/check-runner.mjs';
import { verificationEnvironment } from '../../lib/stage-checks.mjs';

export async function isolated(cwd, task) {
  if ((process.env.APPFOUNDRY_CHECK_RUNNER ?? 'docker') !== 'docker') throw new Error('Docker required');
  const runner = await createCheckRunner({ cwd, run: { platforms: ['web'] }, env: verificationEnvironment() });
  try {
    return await task(runner);
  } finally {
    await runner.close();
  }
}

// Copy the dependency closure from the project lock, including esbuild's
// Linux binary. Installation has network access but never sees submissions.
export function runtimeLock({ packages }) {
  const dependencies = {};
  const selected = { '': { dependencies } };
  function include(name) {
    const path = 'node_modules/' + name;
    if (selected[path]) return;
    const entry = packages[path];
    if (!entry?.integrity) throw new Error('Missing locked dependency: ' + name);
    selected[path] = entry;
    for (const child of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies })) include(child);
  }
  for (const name of ['react', 'react-dom', 'esbuild', 'playwright', '@electric-sql/pglite']) {
    include(name);
    dependencies[name] = selected['node_modules/' + name].version;
  }
  return { lockfileVersion: 3, requires: true, packages: selected };
}

export async function prepare(root) {
  const cwd = join(root, 'runtime');
  await mkdir(cwd, { mode: 0o700 });
  const lock = runtimeLock(JSON.parse(await readFile(new URL('../../package-lock.json', import.meta.url))));
  await writeFile(join(cwd, 'package.json'), JSON.stringify(lock.packages['']));
  await writeFile(join(cwd, 'package-lock.json'), JSON.stringify(lock));
  return isolated(cwd, async runner => {
    const installed = await runner.execute('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd, timeout: 180000, install: true });
    if (installed.code !== 0) throw new Error(installed.stderr);
    const probe = await runner.execute('node', ['--input-type=module', '-e', `
      import { chromium } from 'playwright';
      import { PGlite } from '@electric-sql/pglite';
      import { build } from 'esbuild';
      await build({stdin:{contents:"import 'react-dom/client'",resolveDir:process.cwd()},bundle:true,write:false});
      const db = new PGlite();
      await db.query('select 1');
      await db.close();
      const browser = await chromium.launch();
      console.log(JSON.stringify({ chromium: browser.version(), node: process.version }));
      await browser.close();
    `], { cwd, timeout: 90000 });
    if (probe.code !== 0) throw new Error(probe.stderr);
    const environment = { ...runner.details, ...JSON.parse(probe.stdout), packages: lock.packages[''].dependencies };
    await writeFile(join(root, 'environment.json'), JSON.stringify(environment, null, 2));
    return environment;
  });
}
