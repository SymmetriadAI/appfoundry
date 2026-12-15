create table public.appfoundry_run_history (
  id text collate "C" primary key,
  created_at text collate "C" not null,
  request_id text unique,
  summary jsonb not null
);
create index appfoundry_run_history_order on public.appfoundry_run_history (created_at desc, id desc);
alter table public.appfoundry_run_history enable row level security;
revoke all on table public.appfoundry_run_history from public, anon, authenticated, service_role;
grant select, insert on table public.appfoundry_run_history to service_role;
