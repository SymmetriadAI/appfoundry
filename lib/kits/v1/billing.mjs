// Server only. Resolve the authorized payer, allowlisted price and return URLs on
// the server. A successful redirect never grants access.
export function startSubscription(stripe, { customerId, priceId, successUrl, cancelUrl, requestId }) {
  if (![customerId, priceId, successUrl, cancelUrl, requestId].every(s => typeof s === 'string' && s.trim())) {
    throw new Error('Missing checkout context');
  }
  return stripe.checkout.sessions.create({
    customer: customerId, mode: 'subscription', line_items: [{ price: priceId, quantity: 1 }],
    success_url: successUrl, cancel_url: cancelUrl,
  }, { idempotencyKey: requestId });
}

const changes = new Set(['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted']);
const customerOf = sub => typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;

// The store serializes by customer and commits the event receipt + callback result
// in ONE transaction. On duplicate skip the callback. On error roll both back.
// Read current Stripe state inside that boundary so late events cannot restore a grant.
export async function reconcileSubscription(stripe, { body, signature, secret, live }, store) {
  if (!secret || !signature || typeof live !== 'boolean') throw new Error('Invalid webhook configuration');
  const event = stripe.webhooks.constructEvent(body, signature, secret);
  if (event.livemode !== live || !event.id || event.account) throw new Error('Unexpected Stripe source');
  if (!changes.has(event.type)) return { ignored: true };
  const sub = event.data.object;
  const customerId = customerOf(sub);
  if (!sub.id || !customerId) throw new Error('Missing subscription identity');
  return store.applyOnce({ customerId, eventId: event.id }, async () => {
    const current = await stripe.subscriptions.retrieve(sub.id);
    if (current.id !== sub.id || customerOf(current) !== customerId || current.livemode !== live) {
      throw new Error('Subscription mismatch');
    }
    if (current.items.has_more) throw new Error('Full price list required');
    return { subscriptionId: sub.id, status: current.status, cancelAtPeriodEnd: current.cancel_at_period_end,
      prices: current.items.data.map(item => ({ id: item.price.id, quantity: item.quantity })) };
  });
}

// Supply a transaction callback that commits only when work(tx) returns, and
// rolls back on throw. tx.query uses PostgreSQL positional parameters. Configure
// payer bindings on the server before starting Checkout. This projects billing
// facts only. Grant access separately using the product's agreed entitlement policy.
export function postgresSubscriptionStore(transaction) {
  return {
    applyOnce({ customerId, eventId }, latest) {
      return transaction(async tx => {
        const payer = await tx.query('select owner_kind, owner_id from af_billing.payers where customer_id = $1 for update', [customerId]);
        if (!payer.rows.length) throw new Error('Unknown payer');
        const receipt = await tx.query(
          'insert into af_billing.receipts(event_id, customer_id) values ($1,$2) on conflict do nothing returning event_id',
          [eventId, customerId]);
        if (!receipt.rows.length) return { duplicate: true };
        const current = await latest();
        const updated = await tx.query(`insert into af_billing.subscriptions
          (subscription_id, customer_id, status, cancel_at_period_end, prices) values ($1,$2,$3,$4,$5)
          on conflict (subscription_id) do update set status=excluded.status,
          cancel_at_period_end=excluded.cancel_at_period_end, prices=excluded.prices
          where af_billing.subscriptions.customer_id = excluded.customer_id returning subscription_id`,
        [current.subscriptionId, customerId, current.status, current.cancelAtPeriodEnd, JSON.stringify(current.prices)]);
        if (!updated.rows.length) throw new Error('Payer mismatch');
        return { owner: payer.rows[0], current };
      });
    },
  };
}
