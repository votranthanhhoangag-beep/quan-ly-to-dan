create table public.keepalive_healthcheck (
  id smallint primary key check (id = 1)
);

insert into public.keepalive_healthcheck (id)
values (1);

alter table public.keepalive_healthcheck enable row level security;

revoke all on table public.keepalive_healthcheck from public, anon, authenticated;
grant usage on schema public to anon;
grant select on table public.keepalive_healthcheck to anon;

create policy "Allow anonymous reads of keepalive health-check row"
  on public.keepalive_healthcheck
  for select
  to anon
  using (true);

comment on table public.keepalive_healthcheck is
  'Contains only a fixed non-sensitive row for scheduled Supabase activity checks.';

notify pgrst, 'reload schema';