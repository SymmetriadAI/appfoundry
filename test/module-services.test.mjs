import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createClient } from '@supabase/supabase-js';
import Stripe from 'stripe';
import { emailCode, requireUser, verifyEmailCode } from '../lib/kits/v1/auth.mjs';
import { postgresSubscriptionStore, reconcileSubscription, startSubscription } from '../lib/kits/v1/billing.mjs';
import { acceptInvitation } from '../lib/kits/v1/organization.mjs';
import { downloadPrivate, uploadPrivate } from '../lib/kits/v1/storage.mjs';
import { flowJourney } from '../lib/user-flows.mjs';

test('module histories against PostgreSQL', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await t.test('a superseded invitation cannot confer its role on a later membership', async () => {
    await db.exec(`
      CREATE TABLE invites (id text PRIMARY KEY, role text, status text, email text);
      CREATE TABLE memberships (org text, actor text, role text, PRIMARY KEY(org, actor));
      INSERT INTO invites VALUES ('old','admin','pending','u@example.org');
      UPDATE invites SET status='revoked' WHERE id='old';
      INSERT INTO invites VALUES ('new','reader','pending','u@example.org');`);
    const identity = { actorId: 'u', verifiedEmail: 'u@example.org', organizationId: 'team', roles: ['reader', 'admin'] };
    const accept = id => db.transaction(async tx => {
      const { rows: [invitation] } = await tx.query('SELECT * FROM invites WHERE id=$1 FOR UPDATE', [id]);
      const { invite, member } = acceptInvitation({ ...invitation, organizationId: 'team', expiresAt: 200 }, identity, 100);
      await tx.query("UPDATE invites SET status=$1 WHERE id=$2 AND status='pending'", [invite.status, invite.id]);
      await tx.query('INSERT INTO memberships VALUES ($1,$2,$3)', [member.organizationId, member.userId, member.role]);
    });
    await assert.rejects(accept('old'), /Invitation unavailable/);
    const { rows: before } = await db.query('SELECT * FROM memberships');
    const { rows: invites } = await db.query('SELECT id,status FROM invites ORDER BY id');
    await accept('new');
    const { rows: after } = await db.query('SELECT * FROM memberships');
    assert.deepEqual({
      'old-accepted': invites.find(i => i.id === 'old').status === 'accepted',
      'members-before': before.length, 'new-pending': invites.find(i => i.id === 'new').status === 'pending',
      'members-after': after.length, role: after[0].role,
    }, flowJourney('invite-reissued', 'member').facts);
  });
  await t.test('CSV round trip keeps text identifiers, multiline data and null semantics', async () => {
    await db.exec('CREATE TABLE original (id text PRIMARY KEY, value text, memo text); CREATE TABLE imported (LIKE original INCLUDING ALL);');
    const special = '甲,乙\n"折行"';
    await db.query("INSERT INTO original VALUES ('001',$1,''),('1','普通',NULL)", [special]);
    const { blob } = await db.query("COPY original TO '/dev/blob' WITH (FORMAT csv, HEADER)");
    await db.query("COPY imported FROM '/dev/blob' WITH (FORMAT csv, HEADER)", [], { blob });
    const { rows } = await db.query('SELECT * FROM imported ORDER BY id');
    assert.deepEqual({
      rows: rows.length, 'ids-preserved': rows[0].id === '001' && rows[1].id === '1',
      'multiline-intact': rows[0].value === special, 'null-distinct': rows[0].memo === '' && rows[1].memo === null,
    }, flowJourney('csv-roundtrip', 'operator').facts);
  });
  await t.test('weekly local time survives DST and an override on a single occurrence', async () => {
    await db.exec("SET TIME ZONE 'America/New_York'; CREATE TABLE series AS SELECT start_at FROM generate_series(" +
      "'2026-03-02 09:00'::timestamptz, '2026-03-16 09:00'::timestamptz, interval '1 week') AS g(start_at);" +
      "UPDATE series SET start_at=start_at+interval '1 hour' WHERE start_at::date=date '2026-03-09'; SET TIME ZONE 'UTC';");
    const { rows } = await db.query("SELECT extract(hour FROM start_at)::int AS utc, " +
      "extract(hour FROM start_at AT TIME ZONE 'America/New_York')::int AS local FROM series ORDER BY start_at");
    assert.deepEqual({
      instances: rows.length, 'first-utc-hour': rows[0].utc, 'middle-utc-hour': rows[1].utc,
      'last-utc-hour': rows[2].utc, 'last-local-hour': rows[2].local,
    }, flowJourney('calendar-zone-series', 'attendee').facts);
  });
});

// Real SDKs with deterministic HTTP responses at the transport boundary.
// No network, provider accounts or persistent sessions.
test('Supabase SDK sends the OTP policy, validates the caller and rechecks private media access', async () => {
  const user = { id: 'reader', email: 'reader@example.org' };
  const media = { bucket: 'photos', ownerKind: 'user', scopeId: 'reader', objectId: 'portrait' };
  const requests = [];
  let revoked = false;
  const client = createClient('https://unit.invalid', 'test-publishable', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      const req = new Request(url, init);
      const path = new URL(req.url).pathname;
      requests.push(path);
      if (path === '/auth/v1/otp') {
        const data = await req.json();
        assert.equal(data.email, user.email);
        assert.equal(data.create_user, false);
        assert.equal(data.gotrue_meta_security.captcha_token, 'challenge');
        return Response.json({});
      }
      if (path === '/auth/v1/verify') {
        const data = await req.json();
        assert.equal(data.token, '001122');
        assert.equal(data.type, 'email');
        return Response.json({ user, access_token: 'signed', token_type: 'bearer', expires_in: 3600, refresh_token: 'refresh' });
      }
      if (path === '/auth/v1/user') {
        assert.equal(req.headers.get('authorization'), 'Bearer signed');
        return Response.json(user);
      }
      assert.equal(req.headers.get('authorization'), 'Bearer signed');
      if (req.method === 'POST') {
        assert.equal(path, '/storage/v1/object/photos/user/reader/portrait');
        assert.equal(req.headers.get('x-upsert'), 'false');
        return Response.json({ Key: 'photos/user/reader/portrait', Id: 'portrait' });
      }
      assert.equal(path, '/storage/v1/object/photos/user/reader/portrait');
      return revoked ? Response.json({ message: 'access revoked' }, { status: 403 }) : new Response('photo');
    } },
  });
  await emailCode(client, { email: user.email, captchaToken: 'challenge' });
  const { session } = await verifyEmailCode(client, { email: user.email, token: ' 001122' });
  assert.equal((await requireUser(client, session.access_token)).id, 'reader');
  const file = new Blob(['photo'], { type: 'image/png' });
  const result = await uploadPrivate(client, { ...media, file, maxBytes: 8, types: ['image/png'] });
  assert.equal(result.path, 'user/reader/portrait');
  assert.equal(await (await downloadPrivate(client, media)).text(), 'photo');
  revoked = true;
  await assert.rejects(downloadPrivate(client, media), /access revoked/);
  assert.equal(requests.length, 6);
});

test('Stripe SDK and PostgreSQL keep team and personal subscriptions separate on retry, out-of-order events and rollback', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = await readFile(new URL('../lib/kits/v1/billing.sql', import.meta.url), 'utf8');
  await db.exec(sql);
  await db.exec(sql);
  await db.exec("insert into af_billing.payers values ('cus_team','organization','42'),('cus_person','user','42')");
  const store = postgresSubscriptionStore(work => db.transaction(work));
  const secret = 'unit-only-secret';
  let reads = 0;
  const states = { team: 'active', person: 'active' };
  const stripe = new Stripe('unit-only-key', { maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient(async (url, init) => {
      const path = new URL(url).pathname;
      if (path === '/v1/checkout/sessions') {
        const req = new Request(url, init);
        assert.equal(req.headers.get('idempotency-key'), 'team-order');
        assert.equal(new URLSearchParams(await req.text()).get('customer'), 'cus_team');
        return Response.json({ id: 'cs_team' });
      }
      reads++;
      const owner = path.split('_').at(-1);
      assert.equal(path, '/v1/subscriptions/sub_' + owner);
      if (!states[owner]) return Response.json({ error: { message: 'provider unavailable' } }, { status: 503 });
      return Response.json({ id: 'sub_' + owner, customer: 'cus_' + owner, livemode: false, status: states[owner],
        cancel_at_period_end: false, items: { has_more: false, data: [{ price: { id: 'price_' + owner }, quantity: 1 }] } });
    }),
  });
  const order = await startSubscription(stripe, { customerId: 'cus_team', priceId: 'price_team', successUrl: 'https://unit.invalid/ok',
    cancelUrl: 'https://unit.invalid/cancel', requestId: 'team-order' });
  assert.equal(order.id, 'cs_team');
  function event(id, owner) {
    const body = JSON.stringify({ id, object: 'event', type: 'customer.subscription.updated', livemode: false,
      data: { object: { id: 'sub_' + owner, customer: 'cus_' + owner, status: 'active' } } });
    return { body, live: false, secret, signature: stripe.webhooks.generateTestHeaderString({ payload: body, secret }) };
  }
  const apply = input => reconcileSubscription(stripe, input, store);
  const first = event('evt_1', 'team');
  await assert.rejects(apply({ ...first, body: first.body + ' ' }), /signature/i);
  await assert.rejects(apply({ ...first, live: true }), /source/);
  await assert.rejects(apply(event('evt_unknown', 'other')), /Unknown payer/);
  const results = await Promise.all([apply(first), apply(first)]);
  assert.equal(results.filter(r => r.duplicate).length, 1);
  assert.equal(results.find(r => r.owner).owner.owner_kind, 'organization');
  assert.equal(reads, 1);
  assert.equal((await apply(event('evt_2', 'person'))).owner.owner_kind, 'user');
  states.team = null;
  const cancel = event('evt_4', 'team');
  await assert.rejects(apply(cancel), /provider unavailable/);
  assert.equal((await db.query('select * from af_billing.receipts')).rows.length, 2);
  states.team = 'canceled';
  await apply(cancel);
  await apply(event('evt_3', 'team'));
  const { rows } = await db.query('select customer_id, status, prices from af_billing.subscriptions order by customer_id');
  assert.deepEqual(rows, [
    { customer_id: 'cus_person', status: 'active', prices: [{ id: 'price_person', quantity: 1 }] },
    { customer_id: 'cus_team', status: 'canceled', prices: [{ id: 'price_team', quantity: 1 }] },
  ]);
  assert.equal((await db.query('select * from af_billing.receipts')).rows.length, 4);
});
