-- Faster project and project task reads under the same permissions.
--
-- The SELECT policies on projects and project_tasks called is_admin(),
-- is_staff() and the per-row membership helpers once for every candidate row.
-- Each of those calls resolves the caller's profile and role again, so large
-- task lists such as get_tasks_dashboard paid several lookups per row.
--
-- This migration keeps every rule and only changes how often it is evaluated:
--   * (SELECT public.is_admin()) and (SELECT public.is_staff()) become
--     statement-level init plans. They are STABLE and depend only on the
--     caller and the statement snapshot, so one evaluation per statement
--     equals one per row.
--   * public.is_project_team_member(x) is replaced by x IN the caller's team
--     project set. That set is the same owner-or-member test, read once per
--     statement from the same snapshot, so membership revocation, ownership
--     changes and missing profiles behave exactly as before.
--   * public.is_project_org_admin(id) is replaced by id IN the set of projects
--     whose organization the caller administers, matching that helper's
--     lookup of the stored project row by id.
-- Roles, policy names, commands, write policies and the task executor policy
-- are unchanged. No index is added: the sets use the existing
-- idx_projects_owner, idx_project_members_profile, organization member and
-- idx_projects_org indexes.

-- Policies bind functions by OID at creation. Callers need EXECUTE for those
-- expressions, but no schema USAGE or public RPC for listing project IDs.
CREATE SCHEMA bw_project_access;
REVOKE ALL ON SCHEMA bw_project_access FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION bw_project_access.current_project_team_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- Same rule as is_project_team_member(): owner of the project, or listed in
  -- project_members. project_members.project_id is a NOT NULL foreign key to
  -- projects(id) ON DELETE CASCADE, so every member row names an existing project.
  SELECT p.id
  FROM public.projects p
  WHERE (SELECT public.is_staff()) AND p.owner_profile_id = (SELECT public.current_profile_id())
  UNION
  SELECT pm.project_id
  FROM public.project_members pm
  WHERE (SELECT public.is_staff()) AND pm.profile_id = (SELECT public.current_profile_id())
$$;

COMMENT ON FUNCTION bw_project_access.current_project_team_ids() IS
  'Projects the caller owns or is a member of; the set form of is_project_team_member() for RLS.';

CREATE FUNCTION bw_project_access.current_org_admin_project_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- Same rule as is_project_org_admin(): the project's organization has the
  -- caller as an organization admin.
  SELECT p.id
  FROM public.projects p
  JOIN public.organization_members om ON om.organization_id = p.organization_id
  WHERE (SELECT public.is_staff()) AND om.profile_id = (SELECT public.current_profile_id())
    AND om.role = 'admin'
$$;

COMMENT ON FUNCTION bw_project_access.current_org_admin_project_ids() IS
  'Projects whose organization the caller administers; the set form of is_project_org_admin() for RLS.';

REVOKE ALL ON FUNCTION bw_project_access.current_project_team_ids() FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION bw_project_access.current_org_admin_project_ids() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION bw_project_access.current_project_team_ids() TO authenticated;
GRANT EXECUTE ON FUNCTION bw_project_access.current_org_admin_project_ids() TO authenticated;

ALTER POLICY "Project staff view project tasks"
  ON public.project_tasks
  USING (
    (SELECT public.is_admin())
    OR (
      (SELECT public.is_staff())
      AND project_id IN (SELECT bw_project_access.current_project_team_ids())
    )
  );

ALTER POLICY "Project staff view projects"
  ON public.projects
  USING (
    (SELECT public.is_admin())
    OR (
      (SELECT public.is_staff())
      AND (
        id IN (SELECT bw_project_access.current_project_team_ids())
        OR id IN (SELECT bw_project_access.current_org_admin_project_ids())
      )
    )
  );
