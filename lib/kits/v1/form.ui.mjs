'use client';
import { createElement as h, useRef, useState } from 'react';

// Own only submission state. The host supplies translations, styling and the
// server action, and refreshes domain data after a successful operation.
export function ActionForm({ action, label, labels, children, className, disabled = false, reset = false }) {
  const lock = useRef(false);
  const [state, setState] = useState('idle');
  const pending = state === 'pending';
  async function submit(event) {
    event.preventDefault();
    if (lock.current || disabled) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    lock.current = true;
    setState('pending');
    try {
      await action(values);
      if (reset) form.reset();
      setState('success');
    } catch {
      setState('error');
    } finally {
      lock.current = false;
    }
  }
  return h('form', { 'aria-label': label, 'aria-busy': pending, onSubmit: submit, className,
    onChange: () => { if (!lock.current) setState('idle'); } },
  h('fieldset', { disabled: pending || disabled }, children,
    h('button', { type: 'submit' }, pending ? labels.busy : label)),
  h('span', { role: 'status' }, state === 'success' ? labels.success : ''),
  state === 'error' && h('span', { role: 'alert' }, labels.error));
}
