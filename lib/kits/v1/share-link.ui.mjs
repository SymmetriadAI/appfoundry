'use client';
import { createElement as h } from 'react';
import { ActionForm } from './form.ui.mjs';

// Keep the secret token out of the DOM. Bind issue/revoke to a trusted host
// action. The host controls grant lifetime and refetches current state.
export function RecipientLinkForm({ recipient, issue, revoke, labels, className }) {
  if (recipient) return h(ActionForm, { key: 'revoke', labels, label: labels.revoke, className,
    action: () => revoke() }, h('p', null, recipient));
  return h(ActionForm, { key: 'issue', labels, label: labels.issue, className,
    action: data => issue(data.get('recipient').trim()), reset: true },
  h('label', null, labels.recipient, h('input', { name: 'recipient', required: true, pattern: '.*\\S.*' })));
}
