import { tmpdir } from 'node:os';
import { createStore } from '../lib/store.mjs';
import { createController } from '../lib/engine.mjs';
import { executeStage } from '../lib/stages.mjs';
import { createWorker } from '../lib/worker.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function fixture(t, { staticCheckpoint = false, reviewProbes = false, resumeDraft } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-requirements-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  const controller = createController(store);
  const cli = {};
  for (const script of ['requirements-discovery', 'landing-worker']) {
    const file = fileURLToPath(new URL('./' + script + '.cjs', import.meta.url));
    cli[script] = join(home, script);
    await writeFile(cli[script], '#!/usr/bin/env node\nrequire(' + JSON.stringify(file) + ');', { mode: 0o700 });
  }
  const worker = createWorker(store, { home, executeStage: ctx => executeStage({
    ...ctx, staticCheckpoint, reviewProbes, recovery: resumeDraft?.(ctx),
    cli: ctx.stage === 'discovery' ? cli['requirements-discovery'] : cli['landing-worker'],
  }) });
  return { controller, worker, home };
}
