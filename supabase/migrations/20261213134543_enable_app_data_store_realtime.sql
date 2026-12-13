do $$
begin
  if to_regclass('public.app_data_stores') is null then
    raise exception 'Required table public.app_data_stores does not exist.';
  end if;

  if not exists (
    select 1
    from pg_publication
    where pubname = 'supabase_realtime'
  ) then
    raise exception 'Required publication supabase_realtime does not exist.';
  end if;

  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'app_data_stores'
  ) then
    alter publication supabase_realtime
      add table public.app_data_stores;
  end if;
end;
$$;