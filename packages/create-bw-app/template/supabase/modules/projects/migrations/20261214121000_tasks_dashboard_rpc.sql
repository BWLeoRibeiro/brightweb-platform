-- Tasks dashboard in one round trip.
--
-- SECURITY INVOKER: every read runs as the caller, so project_tasks and
-- projects RLS decide visibility exactly as the previous PostgREST queries did.
-- The caller supplies its own calendar dates so the result follows the
-- application clock, not the database clock.
CREATE FUNCTION public.get_tasks_dashboard(
  p_today date,
  p_next_7_days date,
  p_profile_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_today IS NULL OR p_next_7_days IS NULL OR p_next_7_days < p_today
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100
     OR p_offset IS NULL OR p_offset < 0 THEN
    RAISE EXCEPTION 'Invalid tasks dashboard window' USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH active AS MATERIALIZED (
      SELECT
        t.id,
        t.project_id,
        t.milestone_id,
        t.title,
        t.status,
        t.priority,
        t.due_date,
        t.blocked_reason,
        t.updated_at,
        CASE
          WHEN t.status = 'blocked' THEN 0
          WHEN t.due_date < p_today THEN 1
          WHEN t.due_date = p_today THEN 2
          WHEN t.due_date <= p_next_7_days THEN 3
        END AS attention_rank,
        CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END AS priority_rank
      FROM public.project_tasks t
      WHERE t.status <> 'done'
        AND (p_profile_id IS NULL OR t.assignee_profile_id = p_profile_id)
    ),
    counts AS (
      SELECT
        count(*) AS total,
        count(*) FILTER (WHERE status <> 'blocked' AND due_date >= p_today AND due_date <= p_next_7_days) AS due_this_week,
        count(*) FILTER (WHERE status <> 'blocked' AND due_date < p_today) AS overdue,
        count(*) FILTER (WHERE status = 'blocked') AS blocked,
        count(*) FILTER (WHERE attention_rank IS NOT NULL) AS attention_total
      FROM active
    ),
    page_rows AS (
      SELECT * FROM active
      ORDER BY due_date ASC NULLS LAST, updated_at DESC, id ASC
      LIMIT p_limit OFFSET p_offset
    ),
    attention_rows AS (
      SELECT * FROM active
      WHERE attention_rank IS NOT NULL
      ORDER BY attention_rank, priority_rank, due_date ASC NULLS LAST, updated_at DESC, id ASC
      LIMIT 6
    )
    SELECT jsonb_build_object(
      'total', c.total,
      'due_this_week', c.due_this_week,
      'overdue', c.overdue,
      'blocked', c.blocked,
      'attention_total', c.attention_total,
      'tasks', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', r.id, 'project_id', r.project_id, 'milestone_id', r.milestone_id, 'title', r.title,
          'status', r.status, 'priority', r.priority, 'due_date', r.due_date,
          'blocked_reason', r.blocked_reason, 'updated_at', r.updated_at,
          'projects', CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object('name', p.name, 'code', p.code) END
        ) ORDER BY r.due_date ASC NULLS LAST, r.updated_at DESC, r.id ASC)
        FROM page_rows r LEFT JOIN public.projects p ON p.id = r.project_id
      ), '[]'::jsonb),
      'attention_tasks', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', r.id, 'project_id', r.project_id, 'milestone_id', r.milestone_id, 'title', r.title,
          'status', r.status, 'priority', r.priority, 'due_date', r.due_date,
          'blocked_reason', r.blocked_reason, 'updated_at', r.updated_at,
          'projects', CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object('name', p.name, 'code', p.code) END
        ) ORDER BY r.attention_rank, r.priority_rank, r.due_date ASC NULLS LAST, r.updated_at DESC, r.id ASC)
        FROM attention_rows r LEFT JOIN public.projects p ON p.id = r.project_id
      ), '[]'::jsonb)
    )
    FROM counts c
  );
END;
$$;

COMMENT ON FUNCTION public.get_tasks_dashboard(date, date, uuid, integer, integer) IS
  'Tasks dashboard counts, page and top attention tasks for the caller under RLS.';

REVOKE ALL ON FUNCTION public.get_tasks_dashboard(date, date, uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_tasks_dashboard(date, date, uuid, integer, integer) TO authenticated, service_role;
