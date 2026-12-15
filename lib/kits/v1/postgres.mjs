import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Run explicitly as the deployment owner. transaction must commit on success
// and roll back on error. Never accept a migration list from an HTTP request.
export async function applyMigrations(transaction) {
  const { migrations } = JSON.parse(await readFile(new URL('../../.appfoundry/modules.json', import.meta.url), 'utf8'));
  const scripts = await Promise.all(migrations.map(async ({ file, sha256 }) => {
    if (!/^appfoundry-kit\/v1\/[a-z][a-z0-9-]*(?:\.policy)?\.sql$/.test(file)) throw new Error('Invalid migration path');
    const sql = await readFile(new URL('../../' + file, import.meta.url), 'utf8');
    if (createHash('sha256').update(sql).digest('hex') !== sha256) throw new Error('Changed migration ' + file);
    return { file, sql, sha256 };
  }));
  return transaction(async tx => {
    const execute = sql => tx.exec ? tx.exec(sql) : tx.query(sql);
    await tx.query('select pg_advisory_xact_lock(1717986919)');
    await execute(`create schema if not exists af_kit;
      revoke all on schema af_kit from public;
      create table if not exists af_kit.migrations (
        file text primary key, sha256 text not null, applied_at timestamptz not null default now()
      )`);
    const applied = [];
    for (const { file, sql, sha256 } of scripts) {
      const { rows } = await tx.query('select sha256 from af_kit.migrations where file = $1', [file]);
      if (rows.length) {
        if (rows[0].sha256 !== sha256) throw new Error('Migration history differs for ' + file);
        continue;
      }
      await execute(sql);
      await tx.query('insert into af_kit.migrations (file, sha256) values ($1, $2)', [file, sha256]);
      applied.push(file);
    }
    return applied;
  });
}

// Call from trusted server code inside a fresh database transaction. Verify
// the principal and current resource access independently of request claims.
export async function withScope(transaction, scope, authorize, work) {
  const { actorId, ownerId, ownerKind } = scope;
  if (![actorId, ownerId].every(s => typeof s === 'string' && s.trim()) ||
      !['user', 'organization'].includes(ownerKind)) throw new Error('Invalid scope');
  return transaction(async tx => {
    const principal = Object.freeze({ actorId, ownerId, ownerKind });
    if (await authorize(tx, principal) !== true) throw new Error('Scope denied');
    await tx.query(`select set_config('af.actor', $1, true), set_config('af.kind', $2, true),
      set_config('af.owner', $3, true)`, [actorId, ownerKind, ownerId]);
    return work(tx, principal);
  });
}
