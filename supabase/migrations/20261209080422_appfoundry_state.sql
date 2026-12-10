create table public.appfoundry_state (
  id smallint primary key check (id = 1),
  version bigint not null default 0 check (version >= 0),
  body jsonb not null check (body ? 'runs' and jsonb_typeof(body -> 'runs') = 'object')
);

insert into public.appfoundry_state (id, body) values (1, '{"runs":{}}'::jsonb);

alter table public.appfoundry_state enable row level security;
revoke all on table public.appfoundry_state from public, anon, authenticated, service_role;
grant select, update (version, body) on table public.appfoundry_state to service_role;

insert into storage.buckets (id, name, public, file_size_limit)
values ('appfoundry-artifacts', 'appfoundry-artifacts', false, 3145728);
