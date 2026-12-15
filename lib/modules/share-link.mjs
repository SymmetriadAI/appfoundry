// Select only for expiring, revocable links bound to a named recipient.
// Existing sharing services retain ownership of grants, clocks and revocation.
export default {
  id: 'share-link', label: { 'zh-CN': '定向分享链接', en: 'Recipient links' },
  after: ['auth', 'organization', 'storage'],
  decisions: {
    'link-recipient': {
      question: '仅限可撤销、有期限的定向链接。接收人需满足什么身份和当前访问条件？',
      label: { 'zh-CN': '链接接收人', en: 'Link recipient' },
    },
    'link-expiry': {
      question: '链接何时到期，撤销后如何确保下次请求立即失效？',
      label: { 'zh-CN': '链接有效期', en: 'Link lifetime' },
    },
  },
  provider: 'Use the existing sharing service or a server-side grant store. Check recipient, resource, current access, revocation and expiry on every request. Keep grant secrets out of logs.',
  exports: 'issueRecipientLink, openRecipientLink, revokeRecipientLink',
  test: 'Open a live link as its recipient first. Reopen exactly that URL in a fresh session after revocation and separately at expiry. Verify protected content and metadata are absent. Use a recipient with no independent grant.',
  risk: 'Revoke a working link in a second session and replay the original URL without renewing the grant.',
  combinations: [{
    id: 'link-derivatives', with: ['storage'],
    risk: 'After revocation, retry the original download and cached preview URLs. Inspect bytes as well as metadata.',
  }],
  kit: { since: 23, requiresMigration: true, mutation: ['grant?.recipient === principal.actorId', 'true'] },
  parts: {
    adapter: {
      'resource-matches': 'sha256:resource', readable: 'success', 'metadata-visible': 'metadata',
      'membership-restored': 'changed:memberships', 'grant-transferred': 'changed:grants',
    },
    ui: 'RecipientLinkForm({recipient?, issue(recipient), revoke(), labels: recipient/issue/revoke})',
    migration: 'Hashed, recipient-bound grants in af_links for the Node server kit.',
    policy: 'Readers must match the actor, active scope, link digest and time. Issue and revoke on the trusted backend.',
  },
  scenarios: {
    shared: [
      ['current-recipient', 'accept', { 'resource-matches': true }],
      ['revoked-link', 'deny', { readable: false, 'metadata-visible': false }],
      ['at-expiry', 'deny', { readable: false, 'metadata-visible': false }],
    ],
    tob: [['removed-member-link', 'deny', { readable: false, 'membership-restored': false }]],
    toc: [['switched-account-link', 'deny', { readable: false, 'grant-transferred': false }]],
  },
};
