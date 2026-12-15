import { authorSession } from '../../lib/codex-session.mjs';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invokeCodex } from '../../lib/codex.mjs';
import { DEFAULT_MODEL } from '../../lib/catalog.mjs';
import { assemble, digest, outputs, responseSchema } from './contract.mjs';

export const order = ['tob-on', 'tob-off', 'toc-off', 'toc-on'];
export const model = { model: DEFAULT_MODEL.model, effort: 'medium' };

export async function runTrial(root, id, verify) {
  const cwd = await mkdtemp(join(tmpdir(), 'foundry-reuse-'));
  const session = authorSession();
  try {
    execFileSync('git', ['init', '--quiet'], { cwd });
    const attempts = [];
    for (let index = 0; index <= 2; index++) {
      await generate(root, id, cwd, session, attempts.at(-1));
      const result = await verify(root, id, index);
      attempts.push(result);
      if (!result.check.failures.length) break;
    }
    return attempts;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function generate(root, id, cwd, session, previous) {
  if (!order.includes(id)) throw new Error('Invalid trial');
  const [market, variant] = id.split('-');
  const index = previous ? previous.index + 1 : 0;
  const dir = join(root, id, String(index));
  await mkdir(join(root, id), { recursive: true, mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  const contract = 2;
  const start = performance.now();
  const { specHash, caseHash, prompt, files, run } = await assemble(dir, market, variant === 'on', contract);
  const info = { id, index, model, contract, protocol: run.protocolVersion, specHash, caseHash,
    promptHash: digest(prompt), files, assemblyMs: Math.round(performance.now() - start) };
  let request = prompt;
  let followUp;
  if (previous) {
    const prior = join(root, id, String(previous.index));
    const code = await Promise.all(Object.values(outputs).map(async file => {
      const body = await readFile(join(prior, file), 'utf8');
      if (digest(body) !== previous.sources[file].sha256) throw new Error('Changed submission');
      return file + '\n' + body;
    }));
    followUp = 'Repair your previous submission. Keep the same contract. Return all three files.\nVerification failures:\n' +
      previous.check.failures.join('\n');
    request += '\nRepair your previous submission. Keep the same contract. Return all three files.\n' +
      code.join('\n') + '\nVerification failures:\n' + previous.check.failures.join('\n');
  }
  const usage = [];
  console.log(id, index, 'generating');
  const started = performance.now();
  const source = await invokeCodex({ cwd, stage: 'integration', sandbox: 'read-only', model, textOnly: true,
    session, followUp, pass: index ? 'repair' : 'generation',
    prompt: request, responseSchema, parseResponse: data => data, onModelUsage: u => usage.push(u) });
  info.modelMs = Math.round(performance.now() - started);
  info.usage = usage;
  info.requestHash = digest(usage[0]?.session === 'resumed' ? followUp : request);
  info.sources = {};
  for (const [key, file] of Object.entries(outputs)) {
    await writeFile(join(dir, file), source[key], { flag: 'wx' });
    info.sources[file] = { sha256: digest(source[key]), bytes: Buffer.byteLength(source[key]) };
  }
  await writeFile(join(dir, 'generation.json'), JSON.stringify(info, null, 2));
  console.log(id, index, info.modelMs, 'ms', usage);
}
