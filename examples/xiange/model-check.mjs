// Compare shipping inventory logic against an independent reference model.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultProject } from './serve.mjs';
import { batches, day, group, oracle } from './expectations.mjs';

const { apply, currentBatches, groupBatches, validDate, quantity } = await import(
  pathToFileURL(resolve(process.argv[2] ?? defaultProject, 'dist/assets/inventory.js'))
);
const noon = new Date(day + 'T12:00:00');
for (const date of ['2024-02-29', '2026-12-31']) assert.ok(validDate(date));
for (const date of ['2026-02-29', '2026-11-31', '2026-13-01', '0000-01-01']) assert.ok(!validDate(date));
for (const value of ['1.5', '-1', '0', '100', '1e1', '']) assert.equal(quantity(value, 99), null);
assert.equal(quantity('99', 99), 99);
let seed = 20261213;
const next = (n) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 4294967296) * n);
};
const stats = { add: 0, deduct: 0, undo: 0, invalid: 0 };
for (let trial = 0; trial < 100; trial++) {
  const state = { batches: [], undo: null, emptyWindow: 0 };
  const expected = oracle();
  for (let step = 0; step < 100; step++) {
    const remaining = expected.remaining();
    const choice = next(10);
    const id = 'operation-' + step;
    if (choice < 2 && expected.undoable) {
      const deductionId = state.undo.id;
      expected.undo();
      assert.equal(apply(state, { id, kind: 'undo', deductionId }), 'committed');
      stats.undo++;
    } else if (!remaining.length || choice < 4) {
      const [name, , date] = batches[next(batches.length)];
      const portions = next(99) + 1;
      const key = String(expected.add(name, portions, date));
      assert.equal(apply(state, { id: key, kind: 'add', name, portions, date }), 'committed');
      stats.add++;
    } else if (choice === 9) {
      const before = structuredClone(state);
      const item = remaining[next(remaining.length)];
      const bad = next(2)
        ? { kind: 'undo', deductionId: 'obsolete' }
        : { kind: 'deduct', batchId: String(item.id), version: -1, portions: 1 };
      assert.notEqual(apply(state, { id, ...bad }), 'committed');
      assert.deepEqual(state, before);
      stats.invalid++;
    } else {
      const item = remaining[next(remaining.length)];
      const portions = next(3) === 0 ? item.count : next(item.count) + 1;
      const batchId = String(item.id);
      const version = state.batches.find((x) => x.id === batchId).version;
      expected.consume(item.id, portions);
      assert.equal(apply(state, { id, kind: 'deduct', batchId, version, portions }), 'committed');
      stats.deduct++;
    }
    assert.equal(Boolean(state.undo), expected.undoable);
    const actual = groupBatches(currentBatches(state), noon).flatMap((g) =>
      g.batches.map((x) => [Number(x.id), x.name, x.portions, x.date, g.label])
    );
    assert.deepEqual(
      actual,
      expected
        .remaining()
        .map((x) => [
          x.id,
          x.name,
          x.count,
          x.date,
          x.date ? group((Date.parse(x.date) - Date.parse(day)) / 86400000) : '未知',
        ])
    );
  }
}
console.log('逐步核对 100 组各 100 次操作，种子 20261213', stats);
