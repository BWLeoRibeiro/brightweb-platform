-- Evaluate the Staff check on CRM contacts once per statement instead of once
-- per row. The CRM report aggregate reads every visible contact, and the old
-- USING clause called public.is_staff() (and its role lookup) for each row.
-- public.is_staff() is STABLE and takes no row input, so wrapping it in a
-- scalar subquery lets PostgreSQL run it as an InitPlan with the same answer
-- for the whole statement. Role changes and revocations still apply from the
-- caller's next statement, exactly as before.
-- The policy keeps its name, command (ALL), role (authenticated) and permissive
-- mode; ALTER POLICY changes only USING and leaves WITH CHECK as it was.
ALTER POLICY "Staff manage crm contacts"
  ON public.crm_contacts
  USING ((SELECT public.is_staff()));
