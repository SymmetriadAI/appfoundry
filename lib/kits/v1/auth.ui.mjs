'use client';
import { createElement as h, useState } from 'react';
import { ActionForm } from './form.ui.mjs';

export function EmailCodeForm({ send, verify, labels, className }) {
  const [email, setEmail] = useState('');
  if (!email) return h(ActionForm, { key: 'send', labels, label: labels.send, className,
    action: async data => {
      const address = data.get('email').trim();
      await send(address);
      setEmail(address);
    } },
  h('label', null, labels.email, h('input', { name: 'email', type: 'email', autoComplete: 'email', required: true })));
  return h(ActionForm, { key: email, labels, label: labels.verify, className, reset: true,
    action: data => verify(email, data.get('code').trim()) },
  h('output', null, email),
  h('label', null, labels.code, h('input', { name: 'code', autoComplete: 'one-time-code', required: true, autoFocus: true })),
  h('button', { type: 'button', onClick: () => setEmail('') }, labels.change));
}
