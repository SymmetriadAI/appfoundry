create schema af_organization;
revoke all on schema af_organization from public;
create table af_organization.memberships (
  organization_id text not null,
  user_id text not null,
  role text not null,
  status text not null check (status in ('active', 'removed')),
  primary key (organization_id, user_id)
);
create index memberships_by_user on af_organization.memberships (user_id, organization_id);
create table af_organization.invitations (
  id text primary key, organization_id text not null, email text not null, role text not null,
  expires_at timestamptz not null, status text not null check (status in ('pending', 'revoked', 'accepted')),
  accepted_by text, accepted_at timestamptz,
  check ((status = 'accepted') = (accepted_by is not null and accepted_at is not null))
);
create unique index one_pending_invitation on af_organization.invitations (organization_id, lower(email))
  where status = 'pending';
alter table af_organization.memberships enable row level security;
alter table af_organization.invitations enable row level security;
