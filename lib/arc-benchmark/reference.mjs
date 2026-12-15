import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { build, preview } from 'vite';
import { launchChromium } from '../browser-host.mjs';
import { run } from './runner.mjs';

export const variants = { reference: 'waiting < 30', negative: 'waiting < 20', boundary: 'waiting <= 30' };

// Each experiment transforms only the reference application in memory.
// The pinned upstream suite and the source on disk stay unchanged.
async function compile(variant, wait) {
  const parent = resolve('test-results/arc-runs');
  await mkdir(parent, { recursive: true });
  const outDir = await mkdtemp(join(parent, variant + '-build-'));
  const root = resolve('benchmarks/arc/rail-atlas');
  const options = { root, configFile: false, envFile: false, logLevel: 'error', build: { outDir } };
  let transformed = false;
  const plugin = {
    name: 'transfer-experiment',
    enforce: 'pre',
    transform(code, id) {
      if (id !== join(root, 'src/timetable.ts')) return;
      assert.equal(code.split('waiting < 30').length, 2, 'Expected a single transfer rule');
      transformed = true;
      if (wait !== undefined) {
        // D2003 arrives at 11:00. Move only Z23 and retain its original arrival.
        const original = "'Z23', 'Xining', 'Lhasa', 680, 1840";
        assert(code.includes(original));
        code = code.replace(original, "'Z23', 'Xining', 'Lhasa', " + (660 + wait) + ', ' + (1860 - wait));
      }
      return code.replace('waiting < 30', variants[variant]);
    },
  };
  await build({ ...options, plugins: [plugin] });
  assert(transformed);
  return options;
}

async function serve(options, callback) {
  const server = await preview({ ...options, preview: { host: '127.0.0.1', port: 0, open: false } });
  try {
    return await callback(server.resolvedUrls.local[0]);
  } finally {
    await server.close();
  }
}

async function checkThreshold(variant) {
  const browser = await launchChromium();
  const rows = [];
  try {
    for (const minutes of [29, 30, 31]) {
      const options = await compile(variant, minutes);
      await serve(options, async url => {
        const page = await browser.newPage({ timezoneId: 'Asia/Shanghai' });
        await page.goto(url);
        await page.getByRole('button', { name: /Yancheng.*Lhasa/ }).click();
        const list = page.getByRole('region', { name: 'Transfer plans' });
        await list.getByText('D2001', { exact: true }).waitFor();
        await list.getByText('D2002', { exact: true }).waitFor();
        const visible = await list.getByText('D2003', { exact: true }).isVisible();
        rows.push({ minutes, visible, expected: minutes >= 30 });
        await page.close();
      });
    }
    return rows;
  } finally {
    await browser.close();
  }
}

export async function reference(variant) {
  assert(Object.hasOwn(variants, variant));
  const options = await compile(variant);
  const { outDir } = options.build;
  const hash = createHash('sha256');
  for (const path of (await readdir(outDir, { recursive: true, withFileTypes: true }))
    .filter(f => f.isFile()).map(f => join(f.parentPath, f.name)).sort()) {
    hash.update(path.slice(outDir.length)).update('\0').update(await readFile(path)).update('\0');
  }
  const { folder, result } = await serve(options, url => run('rail', url));
  const threshold = await checkThreshold(variant);
  const trial = { variant, build: hash.digest('hex'), ...result, threshold };
  await writeFile(join(folder, 'trial.json'), JSON.stringify(trial, null, 2) + '\n');
  const [app] = result.applications;
  const missed = threshold.filter(r => r.expected !== r.visible).map(r => r.minutes);
  console.log(variant, 'supplemental mismatches in minutes:', missed);
  if (app.unrun || app.timedOut) return false;
  if (variant === 'reference') return app.passed === app.total && !missed.length;
  if (variant === 'boundary') return app.passed === app.total && missed.join() === '30';
  return missed.join() === '29' && app.cases.some(row =>
    row.id === 'SCN-REQ-4.1-01' && row.status === 'failed' && row.error?.includes('D2003')) &&
    app.cases.every(row => row.requirement.startsWith('REQ-4.') || row.status === 'passed');
}
