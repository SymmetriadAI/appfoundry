// Node 24+. Run from the repository root after installing the locked dependencies.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { verifyFlightStudy, flightScore, flightTrace } from '../../../lib/arc-benchmark/flight-study.mjs';
import { run } from '../../../lib/arc-benchmark/runner.mjs';
import { createTravelServer } from './candidate/server/http.ts';

const mode = process.argv[2];
assert(['score', 'preview', 'walk', 'loss', 'controls'].includes(mode), 'Choose preview, walk, loss, controls or score');
const diagnostic = mode === 'walk' || mode === 'loss';
const root = fileURLToPath(new URL('./candidate/', import.meta.url));
const json = async name => JSON.parse(await readFile(new URL(name, import.meta.url)));
const study = mode === 'score' && await verifyFlightStudy();
const parent = resolve('test-results/arc-runs');
await mkdir(parent, { recursive: true });
const sandbox = await mkdtemp(join(parent, 'flight-' + mode + '-'));
const dist = join(sandbox, 'dist');

async function fingerprint() {
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  const paths = files.filter(f => f.isFile()).map(f => join(f.parentPath, f.name).slice(root.length)).sort();
  const hash = createHash('sha256');
  for (const path of paths) {
    const bytes = await readFile(join(root, path));
    hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  return hash.digest('hex');
}

const candidate = await fingerprint();
execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', join(root, 'tsconfig.web.json'),
  '--outDir', join(dist, 'assets')], { stdio: 'inherit' });
await cp(join(root, 'index.html'), join(dist, 'index.html'));
await cp(join(root, 'src/style.css'), join(dist, 'assets/style.css'));
await cp(join(root, 'public'), dist, { recursive: true });
let time = Date.now();
const server = createTravelServer({ file: join(sandbox, 'orders.json'), dist, onSweepError: err => console.error(err),
  ...(diagnostic && { now: () => time }) });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port + '/flights';
console.log('Local diagnostic', candidate, url);
if (mode === 'controls') {
  try {
    const { controls } = await import('./scope/controls.mjs');
    await controls({ url, candidate, sandbox });
  } finally {
    server.close();
  }
}
if (diagnostic) {
  try {
    const { walk } = await import('./walk.mjs');
    await walk({ url, sandbox, candidate, mode, setTime: value => { time = value; } });
  } finally {
    server.close();
  }
}
if (mode === 'score') {
  try {
    // The server redirects / to /flights. The evaluator preflights a 200 URL.
    // Upstream Chromium scenarios all navigate directly to /.
    const { folder, result } = await run('ctrip', url);
    assert.equal(await fingerprint(), candidate, 'Candidate changed during the trial');
    assert.equal((await verifyFlightStudy()).hash, study.hash, 'Study inputs changed');
    const score = flightScore(study, result);
    const spec = await json('./diagnostic-spec.json');
    const trace = flightTrace(study, score, spec.productMarkdown, await json('./mapping.json'));
    const output = { track: 'diagnostic-v1', candidate, ...score, trace };
    await writeFile(join(folder, 'flight-score.json'), JSON.stringify(output, null, 2) + '\n');
    console.table(score.groups);
    if (score.totals.passed !== score.totals.total) process.exitCode = 1;
  } finally {
    server.close();
  }
}
