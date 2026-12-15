import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { freezePackages } from '../test-support/package-fixture.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { withScope } from '../lib/kits/v1/postgres.mjs';
import { issueRecipientLink, openRecipientLink, revokeRecipientLink } from '../lib/kits/v1/share-link.mjs';
import '../lib/kits/v1/share-link.check.mjs';

const ids = ['organization', 'billing', 'storage', 'social', 'share-link'];
const kit = 'appfoundry-kit/v1/';
test('transactional kit migrations and tenant policies run on PostgreSQL with a restricted reader', async t => {
  const { root, manifest: { migrations }, run } = await freezePackages(t, 'mixed', mod =>
    mod.reuse.parts.policy ? { parts: ['policy'], migrationEntry: 'deploy.mjs' } : {});
  const { applyMigrations } = await import(pathToFileURL(join(root, kit, 'postgres.mjs')));
  assert.deepEqual(migrations.map(item => item.file), ids.flatMap(id => [kit + id + '.sql', kit + id + '.policy.sql']));
  const db = new PGlite();
  t.after(() => db.close());
  const transaction = fn => db.transaction(fn);
  const read = (scope, work) => withScope(transaction, scope, async (tx, principal) => {
    if (principal.ownerKind === 'organization') {
      const result = await tx.query(`select 1 from af_organization.memberships
        where organization_id=$1 and user_id=$2 and status='active'`, [principal.ownerId, principal.actorId]);
      if (!result.rows.length) return false;
    }
    await tx.exec('set local role af_reader');
    return true;
  }, work);
  const team = { actorId: 'reader', ownerKind: 'organization', ownerId: 'same' };
  const personal = { actorId: 'same', ownerKind: 'user', ownerId: 'same' };
  const allowed = (tx, principal, target) => target.resourceId === 'photo';

  await t.test('a collision rolls back earlier schemas and retries preserve checksums', async () => {
    await db.exec('create schema af_links');
    await assert.rejects(applyMigrations(transaction), /already exists/);
    assert.equal((await db.query("select to_regclass('af_storage.files') as name")).rows[0].name, null);
    await db.exec('drop schema af_links');
    assert.deepEqual(await applyMigrations(transaction), migrations.map(item => item.file));
    assert.deepEqual(await applyMigrations(transaction), []);
    await db.exec('begin');
    try {
      await db.exec("update af_kit.migrations set sha256='different'");
      await assert.rejects(applyMigrations(fn => fn(db)), /history differs/);
    } finally { await db.exec('rollback'); }
    await writeFile(join(root, migrations[0].file), 'select 1');
    await assert.rejects(applyMigrations(transaction), /Changed migration/);
    await assert.rejects(verifyFreeze(root, run), /Module files/);
  });

  await db.exec(`create role af_reader;
    grant usage on schema af_storage, af_organization, af_social, af_billing, af_links to af_reader;
    grant select on all tables in schema af_storage, af_organization, af_social, af_billing, af_links to af_reader;
    insert into af_organization.memberships values ('same','reader','member','active'), ('other','reader','member','active');
    insert into af_storage.files values ('user','same','personal','image/jpeg',2,null),
      ('organization','same','team','image/jpeg',3,null), ('organization','same','gone','image/jpeg',1,now());
    insert into af_billing.payers values ('cus-team','organization','same'), ('cus-self','user','same');
    insert into af_billing.subscriptions values ('org','cus-team','active',false,'[]'),('self','cus-self','active',false,'[]');
    insert into af_billing.receipts(event_id, customer_id) values ('evt','cus-self');
    insert into af_social.relations values ('same','writer','approved',false,false), ('same','blocked','approved',false,true)`);

  await t.test('matching user and organization IDs stay isolated across pooled transactions', async () => {
    const values = async tx => (await tx.query(`select
      (select array_agg(object_id) from af_storage.files) as files,
      (select array_agg(user_id) from af_organization.memberships) as members,
      (select array_agg(subscription_id) from af_billing.subscriptions) as subs,
      (select count(*)::int from af_billing.receipts) as receipts,
      (select array_agg(author_id) from af_social.relations) as following`)).rows[0];
    assert.deepEqual(await read(team, values), { files: ['team'], members: ['reader'], subs: ['org'], receipts: 0, following: null });
    assert.deepEqual(await read(personal, values), { files: ['personal'], members: null, subs: ['self'], receipts: 0, following: ['writer'] });
    const empty = { files: null, members: null, subs: null, receipts: 0, following: null };
    assert.deepEqual(await read({ ...personal, actorId: 'reader' }, values), empty);
    assert.deepEqual(await transaction(async tx => { await tx.exec('set local role af_reader'); return values(tx); }), empty);
  });

  await t.test('live grants, revocation, expiry, account switches and lost membership use distinct requests', async () => {
    for (const [scope, recipient] of [[personal, 'friend'], [team, 'reader']]) {
      const issuer = { ...scope, actorId: 'same' };
      const reader = { ...scope, actorId: recipient };
      const issue = expiresAt => transaction(tx => issueRecipientLink(tx, issuer, { recipient, resourceId: 'photo', expiresAt }, allowed));
      const open = (principal, token, authorize = allowed) => read(principal,
        (tx, actor) => openRecipientLink(tx, actor, token, authorize));
      await assert.rejects(issue(Date.now() - 1000), /unavailable/);
      const token = await issue(Date.now() + 60000);
      assert.equal(await open(reader, token), 'photo');
      assert.equal(await open(reader, token, () => false), null);
      assert.equal(await open({ ...personal, actorId: 'reader' }, token), null);
      assert.equal(await transaction(tx => revokeRecipientLink(tx, reader, token)), false);
      assert.equal(await transaction(tx => revokeRecipientLink(tx, issuer, token)), true);
      assert.equal(await open(reader, token), null);
      const next = await issue(Date.now() + 60000);
      await db.exec('update af_links.grants set expires_at = now() where revoked_at is null');
      assert.equal(await open(reader, next), null);
      if (scope === team) {
        const last = await issue(Date.now() + 60000);
        await db.exec("update af_organization.memberships set status='removed' where organization_id='same'");
        await assert.rejects(open(reader, last), /Scope denied/);
      }
    }
  });
});
