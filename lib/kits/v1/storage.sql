-- Object metadata only. Keep the underlying bucket private and check every byte read.
create schema af_storage;
revoke all on schema af_storage from public;
create table af_storage.files (
  owner_kind text not null check (owner_kind in ('user','organization')),
  owner_id text not null, object_id text not null, media_type text not null,
  byte_size bigint not null check (byte_size >= 0), removed_at timestamptz,
  primary key (owner_kind, owner_id, object_id)
);
alter table af_storage.files enable row level security;
