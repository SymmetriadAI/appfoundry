export default {
  id: 'billing', label: { 'zh-CN': '支付与订阅', en: 'Payments and subscriptions' },
  after: ['auth', 'organization'], terms: ['stripe', '订阅通知', '付费订阅', '团队订阅', '购买套餐', '开通会员', '订阅付款', '支付', '付款', 'payment', 'billing', 'subscription payment', 'paid subscription', 'payment webhook', 'checkout session'],
  decisions: {
    payer: { question: '谁付费，权益归个人、团队还是其他主体？', label: { 'zh-CN': '付费主体', en: 'Payer' } },
    entitlement: { question: '支付失败、取消或退款时，权益在什么时间生效或收回？', label: { 'zh-CN': '权益变更', en: 'Entitlement changes' } },
  },
  provider: 'Stripe Checkout and verified webhooks, or incumbent billing system. Bind a trusted customer to the confirmed payer, never assume it is the session user.',
  exports: 'startSubscription, reconcileSubscription, postgresSubscriptionStore',
  test: 'Reject unverified notifications. Deliver a duplicate and an older notification after revocation. Check the correct payer, persisted entitlements and side-effect count.',
  risk: 'Replay, reorder or lose a payment response. Check payer, entitlement and duplicate grants.',
  combinations: [{ id: 'team-billing', with: ['organization'], risk: 'Switch organization after checkout starts. Check which tenant actually receives the grant.' }],
  kit: { peer: 'stripe', assets: ['billing.sql'], mutation: ['idempotencyKey: requestId', "idempotencyKey: 'wrong-key'"] },
  parts: {
    adapter: { 'entitlement-changed': 'changed:entitlements', 'extra-grants': 'delta:grants', 'access-restored': 'changed:access' },
    ui: 'CheckoutForm({payer, quote, checkout(), disabled?, labels: checkout})',
    migration: 'Customer, receipt and subscription ledger for postgresSubscriptionStore.',
    policy: 'Read only the active scope’s payer and subscriptions. Webhook writes require a privileged backend.',
  },
  scenarios: { shared: [
    ['unverified-notification', 'deny', { 'entitlement-changed': false }],
    ['duplicate-notification', 'accept', { 'extra-grants': 0 }],
    ['stale-after-revocation', 'reject', { 'access-restored': false }],
  ] },
};
