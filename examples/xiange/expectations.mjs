// Product expectations recorded before inspecting the implementation.
import assert from 'node:assert/strict';
export const day = '2026-12-13';
export const batches = [
  ['燕麦奶', 3, '2026-12-16'],
  ['土豆', 6, ''],
  ['小番茄', 4, '2026-12-15'],
  ['燕麦奶', 1, '2026-12-13'],
  ['黄瓜', 2, '2026-12-12'],
  ['橙子', 5, '2026-12-14'],
];
export const ordered = [4, 3, 5, 2, 0, 1];
export function group(days) {
  return days < 0 ? '过期' : days < 3 ? '临期' : '以后';
}
export function oracle() {
  const entries = new Map();
  let last = null,
    id = 0;
  return {
    add(name, count, date) {
      assert(Number.isInteger(count) && count >= 1 && count <= 99 && name.trim());
      entries.set(++id, { id, name, count, date });
      return id;
    },
    consume(key, n) {
      const item = entries.get(key);
      assert(item && Number.isInteger(n) && n >= 1 && n <= item.count);
      last = { key, previous: item.count };
      item.count -= n;
    },
    undo() {
      assert(last);
      entries.get(last.key).count = last.previous;
      last = null;
    },
    remaining() {
      return [...entries.values()]
        .filter((x) => x.count > 0)
        .sort((a, b) => (a.date || 'z').localeCompare(b.date || 'z'));
    },
    get undoable() {
      return !!last;
    },
  };
}
const m = oracle();
const ids = batches.map((row) => m.add(...row));
assert.deepEqual(
  m.remaining().map((x) => x.id),
  ordered.map((k) => ids[k])
);
m.consume(ids[3], 1);
m.add('燕麦奶', 6, '2026-12-17');
m.undo();
assert.deepEqual(
  m
    .remaining()
    .filter((x) => x.name === '燕麦奶')
    .map((x) => x.count),
  [1, 3, 6]
);
assert.throws(() => m.undo());
