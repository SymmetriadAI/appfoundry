import { DatabaseSync } from 'node:sqlite';
import { assert, isSlug } from './stage-files.mjs';

// One ephemeral database per comparison. The actor and feature are fixed
// by the worker, never by an argument originating in untrusted page code.
export function openPreviewRecords(record, contract) {
  assert(record.feature === contract.id && contract.entity, 'Missing preview operation.');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE records (key TEXT PRIMARY KEY, label TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL)');
  const add = db.prepare('INSERT INTO records VALUES (?, ?, ?, 1)');
  const list = db.prepare('SELECT * FROM records ORDER BY rowid');
  const update = db.prepare('UPDATE records SET state = ?, version = version + 1 WHERE key = ? AND version = ?');
  const remove = db.prepare('DELETE FROM records WHERE key = ? AND version = ?');
  try {
    for (const item of record.items) add.run(item.key, item.label, item.state);
  } catch (error) {
    db.close();
    throw error;
  }
  const snapshot = () => list.all().map(row => ({ ...row }));
  const writes = [];
  return {
    readRecords: snapshot,
    get writes() { return [...writes]; },
    close: () => db.close(),
    request(actor, command) {
      if (contract.access?.[actor] !== 'allow') return { status: 403 };
      if (!command) return { status: 200, records: snapshot() };
      const { key, version, state } = command;
      const effect = contract.effects?.[contract.entity];
      if (!isSlug(key) || !Number.isSafeInteger(version) || version < 1 ||
        (state === null ? effect !== 'remove' : effect !== 'write' || !isSlug(state))) return { status: 400 };
      const result = state === null ? remove.run(key, version) : update.run(state, key, version);
      if (result.changes !== 1) return { status: 409 };
      writes.push(key);
      return { status: 200, records: snapshot() };
    },
  };
}
