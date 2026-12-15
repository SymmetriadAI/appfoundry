'use client';
import { createElement as h } from 'react';
import { ActionForm } from './form.ui.mjs';

export function FollowForm({ relationship, update, labels, className }) {
  const action = new Map([['none', 'request'], ['pending', 'withdraw'], ['approved', 'unfollow']]).get(relationship);
  if (!action) return null;
  return h(ActionForm, { key: action, labels, label: labels[action], className, action: () => update(action) });
}
