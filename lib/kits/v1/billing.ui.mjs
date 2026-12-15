'use client';
import { createElement as h } from 'react';
import { ActionForm } from './form.ui.mjs';

// Display the server-approved payer and quote. The server resolves the actual
// customer, price and redirect destinations without trusting browser claims.
export function CheckoutForm({ payer, quote, checkout, labels, className, disabled }) {
  return h(ActionForm, { label: labels.checkout, labels, className, disabled: disabled || !payer || !quote,
    action: () => checkout() }, h('p', null, payer), h('strong', null, quote));
}
