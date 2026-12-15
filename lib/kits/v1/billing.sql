-- Run as the application backend's migration owner. Keep this schema off public APIs.
create schema if not exists af_billing;
revoke all on schema af_billing from public;

create table if not exists af_billing.payers (
  customer_id text primary key,
  owner_kind text not null check (owner_kind in ('user', 'organization')),
  owner_id text not null,
  unique (owner_kind, owner_id)
);
create table if not exists af_billing.receipts (
  event_id text primary key,
  customer_id text not null references af_billing.payers(customer_id),
  received_at timestamptz not null default now()
);
create table if not exists af_billing.subscriptions (
  subscription_id text primary key,
  customer_id text not null references af_billing.payers(customer_id),
  status text not null,
  cancel_at_period_end boolean not null,
  prices jsonb not null
);
create index if not exists subscriptions_by_customer on af_billing.subscriptions(customer_id);
