'use client';
import { createElement as h } from 'react';
import { ActionForm } from './form.ui.mjs';

export function InviteForm({ roles, invite, labels, className }) {
  return h(ActionForm, { labels, label: labels.invite, className, reset: true, disabled: !roles.length,
    action: data => invite(data.get('email').trim(), data.get('role')) },
  h('label', null, labels.email, h('input', { type: 'email', name: 'email', required: true })),
  h('label', null, labels.role, h('select', { name: 'role', required: true, defaultValue: '' },
    h('option', { value: '', disabled: true }, labels.role),
    ...roles.map(({ id, label }) => h('option', { key: id, value: id }, label)))));
}
