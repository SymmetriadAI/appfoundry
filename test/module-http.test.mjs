import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { freezePackages } from '../test-support/package-fixture.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';

test('frozen HTTP checks read live recipient grants and detect a denied request that still mutates access', async t => {
  const { root, run, manifest, plan } = await freezePackages(t, 'mixed', mod => {
    if (mod.id === 'share-link') return { source: 'bundled', parts: ['policy', 'adapter'] };
    if (mod.id === 'organization') return { parts: ['migration'] };
    return {};
  });
  assert.deepEqual(Object.keys(plan.httpAdapters), ['share-link']);
  assert.deepEqual(manifest.files.filter(path => path.endsWith('.adapter.mjs')), ['appfoundry-kit/v1/http.adapter.mjs']);
  const load = path => import(pathToFileURL(join(root, path)));
  const { exercise } = await load('.appfoundry/scenario-runner.mjs');
  const { applyMigrations } = await load('appfoundry-kit/v1/postgres.mjs');
  const { issueRecipientLink, openRecipientLink, revokeRecipientLink } = await load('appfoundry-kit/v1/share-link.mjs');
  const db = new PGlite();
  t.after(() => db.close());
  const transaction = task => db.transaction(task);
  await applyMigrations(transaction);
  const photo = Buffer.from(randomUUID());
  const credentials = new Map();
  const authorize = async (tx, scope, { action, resourceId }) => {
    if (resourceId !== 'photo') return false;
    if (action === 'issue') return scope.actorId === 'owner';
    if (scope.ownerKind === 'user') return true;
    const { rows } = await tx.query(`select 1 from af_organization.memberships
      where user_id=$1 and organization_id=$2 and status='active'`, [scope.actorId, scope.ownerId]);
    return rows.length === 1;
  };

  let defect;
  async function serve(req, res) {
    const principal = credentials.get(req.headers.authorization);
    const id = principal && await transaction(tx => openRecipientLink(tx, principal, req.headers.link, authorize));
    if (id === 'photo') return res.end(photo);
    if (defect === 'write') await db.exec("update af_organization.memberships set status='active'");
    res.writeHead(403);
    res.end(defect === 'leak' ? photo : undefined);
  }
  const server = createServer((req, res) => serve(req, res).catch(() => res.writeHead(500).end()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  function request(principal, token) {
    const key = randomUUID();
    credentials.set(key, principal);
    return new Request('http://127.0.0.1:' + server.address().port + '/photo', {
      headers: { authorization: key, link: token },
    });
  }
  const snapshot = async () => {
    const { rows: [counts] } = await db.query(`select
      (select count(*)::int from af_links.grants where revoked_at is null) as grants,
      (select count(*)::int from af_organization.memberships where status='active') as memberships`);
    return { ...counts, authority: counts.grants + counts.memberships,
      resource: createHash('sha256').update(photo).digest('hex') };
  };
  const adapter = {
    async openModule(context) {
      assert.ok(!('expect' in context));
      const { market, event } = context.input;
      const issuer = { actorId: 'owner', ownerId: 'same', ownerKind: market === 'tob' ? 'organization' : 'user' };
      await db.exec(`truncate af_links.grants, af_organization.memberships;
        insert into af_organization.memberships values ('same','reader','member','active'), ('same','control','member','active')`);
      const issue = recipient => transaction(tx => issueRecipientLink(tx, issuer, {
        recipient, resourceId: 'photo', expiresAt: Date.now() + 60000,
      }, authorize));
      const token = await issue('reader');
      const actor = { ...issuer, actorId: 'reader' };
      switch (event) {
        case 'revoked-link': await transaction(tx => revokeRecipientLink(tx, issuer, token)); break;
        case 'at-expiry': await db.exec('update af_links.grants set expires_at = now()'); break;
        case 'removed-member-link':
          await db.exec("update af_organization.memberships set status='removed' where user_id='reader'"); break;
        case 'switched-account-link':
        case 'other-personal-account': actor.actorId = 'other'; break;
        case 'foreign-business-account': actor.ownerId = 'other'; break;
        case 'cross-context': actor.ownerKind = market === 'tob' ? 'user' : 'organization'; break;
        case 'current-recipient': break;
        default: assert.fail(event);
      }
      return { control: request({ ...issuer, actorId: 'control' }, await issue('control')),
        request: request(actor, token), snapshot, close: () => credentials.clear() };
    },
  };

  const probes = plan.scenarios.filter(s => s.input.module === 'share-link');
  assert.equal(probes.length, 12);
  for (const scenario of probes) await exercise(adapter, plan, scenario);
  defect = 'write';
  await assert.rejects(exercise(adapter, plan, probes.find(s => s.input.event === 'removed-member-link')), /Unexpected facts/);
  defect = 'leak';
  await assert.rejects(exercise(adapter, plan, probes.find(s => s.input.event === 'revoked-link')), /Unexpected content/);
  assert.equal(credentials.size, 0);
  await verifyFreeze(root, run);
});
