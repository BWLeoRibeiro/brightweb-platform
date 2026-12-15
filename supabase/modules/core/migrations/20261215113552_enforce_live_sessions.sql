-- enforce_live_sessions
-- target: core
-- created_at: 2026-12-15T11:35:52.858Z

-- Keep installation atomic even for migration runners without an outer transaction.
do $install$
begin
  if coalesce(current_setting('pgrst.db_pre_request', true), '') not in ('', 'bw_auth_private.require_live_session')
    or coalesce(current_setting('pgrst.db_pre_config', true), '') <> ''
    or exists (
    select 1 from pg_catalog.pg_db_role_setting s
    cross join lateral unnest(s.setconfig) as config(setting)
    where s.setrole in (0, 'authenticator'::regrole)
      and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))
      and (setting like 'pgrst.db_pre_request=%' or setting like 'pgrst.db_pre_config=%')
      and setting not in ('pgrst.db_pre_config=', 'pgrst.db_pre_request=', 'pgrst.db_pre_request=bw_auth_private.require_live_session')
  ) then
    raise exception 'Existing PostgREST pre-request hook requires integration before installing session checks';
  end if;

  -- Check downstream prerequisites before revoking any existing sessions.
  if exists (
    select 1 from pg_catalog.pg_policy
    where (polrelid = 'storage.objects'::regclass and polname = 'bw_storage_live_session')
       or (polrelid = 'public.app_activity_events'::regclass and polname = 'bw_activity_live_session')
  ) then
    raise exception 'Live session policy name already in use';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'storage.objects'::regclass and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.app_activity_events'::regclass and relrowsecurity
  ) then
    raise exception 'Live session policies require RLS on Storage objects and activity events';
  end if;

  create schema bw_auth_private;
  revoke all on schema bw_auth_private from public, anon, authenticated, service_role;
  grant usage on schema bw_auth_private to anon, authenticated, service_role;

  -- Only this predicate needs access to Auth tables. Never accept an identity
  -- or session id as an argument from a caller.
  create function bw_auth_private.has_live_session()
  returns boolean language plpgsql stable security definer set search_path = ''
  as $check$
  declare
    session_claim text := auth.jwt() ->> 'session_id';
  begin
    if session_claim is null or session_claim !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      return false;
    end if;
    return exists (
      select 1 from auth.sessions s
      join auth.users u on u.id = s.user_id
      where s.id = session_claim::uuid and s.user_id = auth.uid()
        and (s.not_after is null or s.not_after > statement_timestamp())
        and (u.banned_until is null or u.banned_until <= statement_timestamp())
    );
  end;
  $check$;
  revoke all on function bw_auth_private.has_live_session() from public, anon, service_role;
  grant execute on function bw_auth_private.has_live_session() to authenticated;

  create function bw_auth_private.require_live_session()
  returns void language plpgsql stable security definer set search_path = ''
  as $guard$
  begin
    if current_setting('role') in ('anon', 'service_role') then
      return;
    end if;
    if not bw_auth_private.has_live_session() then
      raise sqlstate 'PT401' using message = 'A current session is required';
    end if;
  end;
  $guard$;
  revoke all on function bw_auth_private.require_live_session() from public;
  grant execute on function bw_auth_private.require_live_session() to anon, authenticated, service_role;

  -- Auth runs these triggers with its own privileges. Session deletion also
  -- invalidates its refresh tokens. Never restore old sessions on unban.
  create function bw_auth_private.revoke_banned_sessions()
  returns trigger language plpgsql security invoker set search_path = ''
  as $revoke$
  begin
    delete from auth.sessions where user_id = new.id;
    return new;
  end;
  $revoke$;
  revoke all on function bw_auth_private.revoke_banned_sessions() from public, anon, authenticated, service_role;
  create trigger bw_revoke_banned_sessions
    after update of banned_until on auth.users for each row
    when (new.banned_until is distinct from old.banned_until
          and (new.banned_until > statement_timestamp() or old.banned_until > statement_timestamp()))
    execute function bw_auth_private.revoke_banned_sessions();

  -- Serialize a racing sign-in with the ban update on the same account.
  create function bw_auth_private.check_session_owner()
  returns trigger language plpgsql security invoker set search_path = ''
  as $owner$
  begin
    perform 1 from auth.users where id = new.user_id
      and (banned_until is null or banned_until <= statement_timestamp()) for share;
    if not found then
      raise exception 'Session owner is unavailable' using errcode = '42501';
    end if;
    return new;
  end;
  $owner$;
  revoke all on function bw_auth_private.check_session_owner() from public, anon, authenticated, service_role;
  create trigger bw_check_session_owner
    before insert on auth.sessions for each row execute function bw_auth_private.check_session_owner();

  delete from auth.sessions s using auth.users u
    where u.id = s.user_id and u.banned_until > statement_timestamp();

  execute format('alter role authenticator in database %I set pgrst.db_pre_request = %L',
    current_database(), 'bw_auth_private.require_live_session');
  notify pgrst, 'reload config';
end;
$install$;
