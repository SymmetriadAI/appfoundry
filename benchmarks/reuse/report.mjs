import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tokenTotals } from '../../lib/model-usage.mjs';
import { order } from './generate.mjs';

const sum = (items, fn) => items.reduce((n, item) => n + fn(item), 0);
const passed = attempt => attempt.check.failures.length === 0;

function summarize(id, attempts) {
  assert(attempts.length, 'Missing trial ' + id);
  const first = attempts[0];
  const last = attempts.at(-1);
  for (const [index, item] of attempts.entries()) {
    assert.equal(item.index, index);
    assert(!index || !passed(attempts[index - 1]), 'Unexpected repair after acceptance');
    assert.equal(item.promptHash, first.promptHash);
    assert(item.usage.length > 0, 'Missing token usage');
    for (const u of item.usage) {
      assert([u.input_tokens, u.cached_input_tokens, u.output_tokens].every(n => Number.isSafeInteger(n) && n >= 0)
        && u.cached_input_tokens <= u.input_tokens, 'Incomplete token usage');
    }
  }
  const usage = attempts.flatMap(a => a.usage);
  const input = sum(usage, u => u.input_tokens);
  const output = sum(usage, u => u.output_tokens);
  return {
    id, firstPassed: passed(first), finalPassed: passed(last), repairs: attempts.length - 1,
    modelMs: sum(attempts, a => a.modelMs), checkMs: sum(attempts, a => a.check.ms),
    assemblyMs: sum(attempts, a => a.assemblyMs), input, cachedInput: sum(usage, u => u.cached_input_tokens),
    output, tokens: input + output, sourceBytes: sum(Object.values(last.sources), s => s.bytes),
  };
}

export function comparison(attempts, market) {
  const ids = trialIds(market);
  const reference = attempts[0];
  for (const item of attempts) {
    assert(ids.includes(item.id));
    assert.equal(item.contract ?? 1, reference.contract ?? 1);
    assert.deepEqual(item.model, reference.model);
    assert.equal(item.protocol, reference.protocol);
    assert.equal(item.check.suiteHash, reference.check.suiteHash);
    assert.equal(item.check.imageId, reference.check.imageId);
    const pair = attempts.filter(other => other.id.split('-')[0] === item.id.split('-')[0]);
    assert(pair.every(other => item.specHash === other.specHash && item.caseHash === other.caseHash),
      'Unmatched business specification or acceptance cases');
  }
  const trials = ids.map(id => summarize(id, attempts.filter(a => a.id === id)));
  const totals = {};
  const cache = {};
  for (const variant of ['on', 'off']) {
    const rows = trials.filter(t => t.id.endsWith('-' + variant));
    totals[variant] = Object.fromEntries(Object.keys(rows[0]).filter(key => key !== 'id')
      .map(key => [key, sum(rows, row => Number(row[key]))]));
    totals[variant].trials = rows.length;
    const turns = attempts.filter(a => a.id.endsWith('-' + variant)).flatMap(a => a.usage);
    const { cache_hit_rate, uncached_input_tokens } = tokenTotals(turns);
    cache[variant] = { cache_hit_rate, uncached_input_tokens, resumed: turns.filter(t => t.session === 'resumed').length };
  }
  return { model: reference.model, contract: reference.contract ?? 1, protocol: reference.protocol, suiteHash: reference.check.suiteHash,
    imageId: reference.check.imageId, trials, totals, cache };
}

export function trialIds(market) {
  if (!market) return order;
  if (!['tob', 'toc'].includes(market)) throw new Error('Expected tob or toc');
  return order.filter(id => id.startsWith(market + '-'));
}

export async function report(root, attempts, market) {
  const result = comparison(attempts, market);
  await writeFile(join(root, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  console.table(result.trials);
  console.table(result.totals);
  console.table(result.cache);
  if (result.trials.some(row => !row.finalPassed)) process.exitCode = 1;
}
