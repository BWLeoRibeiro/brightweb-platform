-- protect_realtime_and_storage_sessions
-- target: core
-- created_at: 2026-12-15T11:51:25.088Z

-- Realtime and Storage evaluate RLS independently of PostgREST's request hook.
-- Restrictive policies intersect with the existing audience and bucket rules.
do $install$
begin
  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'storage.objects'::regclass and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.app_activity_events'::regclass and relrowsecurity
  ) then
    raise exception 'Live session policies require RLS on Storage objects and activity events';
  end if;

  create policy bw_activity_live_session on public.app_activity_events
    as restrictive for select to authenticated
    using ((select bw_auth_private.has_live_session()));

  create policy bw_storage_live_session on storage.objects
    as restrictive for all to authenticated
    using ((select bw_auth_private.has_live_session()))
    with check ((select bw_auth_private.has_live_session()));
end;
$install$;
