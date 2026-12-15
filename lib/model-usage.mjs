// Codex counts cached tokens as a subset of input. Missing measurements
// must stay unknown, including when aggregating partially reported calls.
const count = n => Number.isSafeInteger(n) && n >= 0;

export function tokenTotals(turns) {
  function sum(field) {
    if (!turns.length || !turns.every(row => count(row[field]))) return null;
    return turns.reduce((total, row) => total + row[field], 0);
  }
  const input = sum('input_tokens');
  const cached = turns.some(row => row.cached_input_tokens > row.input_tokens) ? null : sum('cached_input_tokens');
  return {
    input_tokens: input, cached_input_tokens: cached, output_tokens: sum('output_tokens'),
    uncached_input_tokens: input !== null && cached !== null ? input - cached : null,
    cache_hit_rate: input && cached !== null ? cached / input : null,
  };
}

export function usageMessage(event) {
  const totals = tokenTotals([event]);
  const rate = totals.cache_hit_rate;
  const hit = rate === null ? '未知' : (100 * rate).toFixed(1) + '%';
  return [event.pass, event.session, '输入 ' + (totals.input_tokens ?? '未知'),
    '缓存 ' + (totals.cached_input_tokens ?? '未知') + ' (' + hit + ')',
    '未缓存 ' + (totals.uncached_input_tokens ?? '未知'), '输出 ' + (totals.output_tokens ?? '未知')].filter(Boolean).join(' · ');
}
