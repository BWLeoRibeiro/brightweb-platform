-- Evaluate the Staff check on organizations once per statement instead of once
-- per row. public.is_staff() is STABLE and takes no row input, so wrapping it in
-- a scalar subquery lets PostgreSQL run it as an InitPlan with the same answer.
-- The policy keeps its name, command (ALL), role (authenticated) and permissive
-- mode; ALTER POLICY changes only USING and leaves WITH CHECK as it was.
ALTER POLICY "Staff manage organizations"
  ON public.organizations
  USING ((SELECT public.is_staff()));
