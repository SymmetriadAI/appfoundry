import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { safeDiagnostic } from './codex.mjs';
import { createStore } from './store.mjs';
import { createWorker } from './worker.mjs';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export function loadProjectEnvironment() {
  const dotEnv = join(projectRoot, '.env');
  if (existsSync(dotEnv)) process.loadEnvFile(dotEnv);
}

export function settings() {
  loadProjectEnvironment();
  const home = resolve(process.env.APPFOUNDRY_HOME || join(homedir(), '.appfoundry'));
  return {
    home,
    importRoots: process.env.APPFOUNDRY_IMPORT_ROOTS ?? '',
    store: createStore({ home }),
    token: process.env.APPFOUNDRY_TOKEN ?? '',
    pollMs: process.env.SUPABASE_URL ? 2500 : 700,
    port: Number(process.env.APPFOUNDRY_PORT ?? 3847),
  };
}

export async function runWorker(config, signal) {
  const { executeStage } = await import('./stages.mjs');
  const worker = createWorker(config.store, { ...config, executeStage });
  while (!signal.aborted) {
    try {
      if (await worker.tick(signal)) continue;
    } catch (error) {
      process.stderr.write(`[appfoundry] 工作器错误：${safeDiagnostic(error.message)}\n`);
    }
    await delay(config.pollMs, null, { signal }).catch(error => {
      if (!signal.aborted) throw error;
    });
  }
}
