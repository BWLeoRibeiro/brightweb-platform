-- activity_staff_policy_initplan
-- target: core
-- created_at: 2026-12-15T12:03:40.230Z

-- Only the STABLE staff lookup is independent of the event. Keep the audience
-- check per row and leave the restrictive live-session policy untouched.
do $migration$
declare
  previous_path text := pg_catalog.current_setting('search_path');
begin
  -- Qualify function names when deparsing so a customized policy is never
  -- replaced just because it has the same name as the packaged policy.
  perform pg_catalog.set_config('search_path', 'pg_catalog', true);
  if exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public' and tablename = 'app_activity_events'
      and policyname = 'Staff can view app activity events'
      and cmd = 'SELECT' and permissive = 'PERMISSIVE' and roles = array['authenticated']::name[]
      and qual = '(public.is_staff() AND public.can_view_app_activity_event(domain, entity_table, entity_id, payload))'
  ) then
    alter policy "Staff can view app activity events" on public.app_activity_events
      using ((select public.is_staff())
        and public.can_view_app_activity_event(domain, entity_table, entity_id, payload));
  end if;
  perform pg_catalog.set_config('search_path', previous_path, true);
end;
$migration$;
