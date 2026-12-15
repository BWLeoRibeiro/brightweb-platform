-- Aggregate CRM report figures in one consistent statement instead of
-- transferring every contact and organization row to the application.
-- SECURITY INVOKER keeps the caller's row level security on crm_contacts,
-- organizations and profiles, exactly as the previous row reads did.
-- Groups carry a first_id (the smallest id in the group, byte order) so the
-- application can keep the original first-seen ordering for tied entries.

CREATE OR REPLACE FUNCTION public.get_crm_report_aggregates()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH contact_groups AS (
    SELECT
      GROUPING(c.status, c.source, c.owner_id, c.organization_id) AS grouping_set,
      c.status,
      c.source,
      c.owner_id,
      c.organization_id,
      count(*) AS contact_count,
      min(c.id::text COLLATE "C") AS first_id
    FROM public.crm_contacts c
    GROUP BY GROUPING SETS ((c.status), (c.source), (c.owner_id), (c.organization_id), ())
  ),
  organization_counts AS (
    SELECT o.id, o.name, o.industry, o.website_url, g.contact_count
    FROM contact_groups g
    JOIN public.organizations o ON o.id = g.organization_id
    WHERE g.grouping_set = 14
  ),
  top_organization_floor AS (
    SELECT coalesce(
      (SELECT contact_count FROM organization_counts ORDER BY contact_count DESC OFFSET 5 LIMIT 1),
      1
    ) AS contact_count
  )
  SELECT jsonb_build_object(
    'total_contacts', coalesce((SELECT contact_count FROM contact_groups WHERE grouping_set = 15), 0),
    'contacts_with_organization', coalesce((
      SELECT sum(contact_count) FROM contact_groups WHERE grouping_set = 14 AND organization_id IS NOT NULL
    ), 0),
    'by_status', coalesce((
      SELECT jsonb_agg(jsonb_build_object('status', status, 'count', contact_count) ORDER BY first_id)
      FROM contact_groups WHERE grouping_set = 7
    ), '[]'::jsonb),
    'by_source', coalesce((
      SELECT jsonb_agg(jsonb_build_object('source', source, 'count', contact_count) ORDER BY first_id)
      FROM contact_groups WHERE grouping_set = 11
    ), '[]'::jsonb),
    'by_owner', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'owner_id', g.owner_id,
        'count', g.contact_count,
        'profile', CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object(
          'first_name', p.first_name,
          'last_name', p.last_name,
          'email', p.email
        ) END
      ) ORDER BY g.first_id)
      FROM contact_groups g
      LEFT JOIN public.profiles p ON p.id = g.owner_id
      WHERE g.grouping_set = 13
    ), '[]'::jsonb),
    'total_organizations', (SELECT count(*) FROM public.organizations),
    'organizations_with_contacts', (SELECT count(*) FROM organization_counts),
    -- Every organization tied with the sixth-highest count is returned so the
    -- application applies its locale-aware name ordering before taking six.
    'top_organization_candidates', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', oc.id,
        'name', oc.name,
        'industry', oc.industry,
        'website_url', oc.website_url,
        'contact_count', oc.contact_count
      ) ORDER BY oc.id)
      FROM organization_counts oc, top_organization_floor floor
      WHERE oc.contact_count >= floor.contact_count
    ), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.get_crm_report_aggregates() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_crm_report_aggregates() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_crm_report_aggregates() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_crm_report_aggregates() TO service_role;
