create schema af_social;
revoke all on schema af_social from public;
create table af_social.relations (
  viewer_id text not null, author_id text not null,
  follow text not null check (follow in ('none', 'pending', 'approved')),
  blocked_by_viewer boolean not null, blocked_by_author boolean not null,
  primary key(viewer_id, author_id), check (viewer_id <> author_id)
);
create index relations_by_author on af_social.relations(author_id, viewer_id);
alter table af_social.relations enable row level security;
