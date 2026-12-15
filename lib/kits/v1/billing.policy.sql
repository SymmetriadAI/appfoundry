-- Webhook writes use the backend role. Expose no receipts or cross-payer records.
alter table af_billing.payers enable row level security;
alter table af_billing.subscriptions enable row level security;
alter table af_billing.receipts enable row level security;
create policy scoped_payers on af_billing.payers for select using (
  owner_kind = current_setting('af.kind', true) and owner_id = current_setting('af.owner', true)
  and nullif(current_setting('af.actor', true), '') is not null
  and (owner_kind = 'organization' or owner_id = current_setting('af.actor', true))
);
create policy scoped_subscriptions on af_billing.subscriptions for select using (
  exists (select from af_billing.payers p where p.customer_id = subscriptions.customer_id)
);
create index if not exists receipts_by_customer on af_billing.receipts(customer_id);
