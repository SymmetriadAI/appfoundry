#!/usr/bin/env node
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runTrial } from '../benchmarks/reuse/generate.mjs';
import { report, trialIds } from '../benchmarks/reuse/report.mjs';
import { prepare } from '../benchmarks/reuse/runtime.mjs';
import { verify } from '../benchmarks/reuse/verify.mjs';

const [mode, ...options] = process.argv.slice(2);
const source = mode === '--replay' ? options.shift() : undefined;
const [market, ...rest] = options;
if (rest.length || !(mode === '--run' || (mode === '--replay' && source))) {
  console.log('Usage: npm run eval:reuse -- (--run | --replay <result-directory>) [tob|toc]');
  if (mode && mode !== '--help') process.exitCode = 2;
} else {
  const order = trialIds(market);
  const base = resolve(source ?? 'test-results');
  if (mode === '--run') await mkdir(base, { recursive: true });
  const output = await mkdtemp(join(base, source ? 'replay-' : 'reuse-ab-'));
  console.log('Results', output);
  const attempts = [];
  try {
    console.log(await prepare(output));
    if (mode === '--run') {
      for (const id of order) attempts.push(...await runTrial(output, id, verify));
    } else {
      const root = base;
      for (const id of order) {
        const indices = (await readdir(join(root, id))).filter(file => /^\d+$/.test(file)).sort();
        for (const index of indices) attempts.push(await verify(root, id, Number(index), output));
      }
    }
    await report(output, attempts, market);
  } finally {
    await rm(join(output, 'runtime'), { recursive: true, force: true });
  }
}
