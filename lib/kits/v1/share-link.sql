create schema af_links;
revoke all on schema af_links from public;
create table af_links.grants (
  digest text primary key check (digest ~ '^[0-9a-f]{64}$'),
  issuer text not null, recipient text not null,
  owner_kind text not null check (owner_kind in ('user','organization')),
  owner_id text not null, resource_id text not null,
  expires_at timestamptz not null, revoked_at timestamptz
);
create index grants_by_owner on af_links.grants(owner_kind, owner_id, resource_id);
create index grants_by_recipient on af_links.grants(recipient, expires_at) where revoked_at is null;
alter table af_links.grants enable row level security;
