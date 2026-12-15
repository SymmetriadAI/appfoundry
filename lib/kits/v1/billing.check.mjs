import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startSubscription, reconcileSubscription } from './billing.mjs';

test('billing ignores stale payloads, deduplicates and rejects mismatched accounts', async () => {
  const input = { body: 'signed body', signature: 'signature', secret: 'test', live: false };
  const old = { id: 's', customer: 'c', status: 'active' };
  const current = { ...old, status: 'canceled', livemode: false, items: { data: [] } };
  const stripe = {
    checkout: { sessions: { create: (body, options) => ({ body, options }) } },
    webhooks: { constructEvent(body, signature) {
      if (signature !== input.signature) throw new Error('Bad signature');
      return { id: body, livemode: false, type: 'customer.subscription.updated', data: { object: old } };
    } },
    subscriptions: { retrieve: async () => current },
  };
  const { options } = startSubscription(stripe, { customerId: 'c', priceId: 'p', requestId: 'r', successUrl: '/done', cancelUrl: '/cancel' });
  assert.equal(options.idempotencyKey, 'r');
  const receipts = new Set();
  const store = { async applyOnce({ eventId }, read) {
    if (receipts.has(eventId)) return { duplicate: true };
    const result = await read();
    receipts.add(eventId);
    return result;
  } };
  const submit = extra => reconcileSubscription(stripe, { ...input, ...extra }, store);
  await assert.rejects(submit({ signature: 'other' }), /signature/);
  assert.equal((await submit()).status, 'canceled');
  assert.ok((await submit()).duplicate);
  current.customer = 'other';
  await assert.rejects(submit({ body: 'new' }), /mismatch/);
  assert.equal(receipts.size, 1);
});
