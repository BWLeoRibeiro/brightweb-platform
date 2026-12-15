-- Permanent member-task removal keeps only a content-free retry receipt.
DO $migration$
BEGIN
  IF current_user IN ('anon','authenticated','service_role','authenticator') OR NOT pg_catalog.pg_has_role(current_user,
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.project_tasks'::regclass),'USAGE') THEN
    RAISE EXCEPTION 'Trusted application schema owner required.' USING ERRCODE='42501';
  END IF;
  -- Keep the unique actor/request key across every action, including races
  -- between projects. Detached requests retain no task or submission content.
  ALTER TABLE bw_projects_private.requests ALTER COLUMN task_id DROP NOT NULL;
  EXECUTE $definition$
CREATE FUNCTION public.delete_project_client_task(p_project_id uuid,p_task_id uuid,p_request_id uuid,p_expected_revision integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid; task public.project_tasks%ROWTYPE; prior bw_projects_private.requests%ROWTYPE; receipt jsonb;
BEGIN
  actor:=bw_projects_private.lock_actor(p_project_id,true);
  IF NOT (public.is_admin() OR public.is_project_owner_member(p_project_id)) THEN
    RAISE EXCEPTION 'Only project managers can delete tasks.' USING ERRCODE='42501';
  END IF;
  IF p_task_id IS NULL OR p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<0 THEN
    RAISE EXCEPTION 'Expected task revision and request key required.' USING ERRCODE='22023';
  END IF;
  receipt:=jsonb_build_object('deletedTaskId',p_task_id);
  SELECT * INTO prior FROM bw_projects_private.requests WHERE actor_profile_id=actor AND request_id=p_request_id;
  IF FOUND THEN
    IF prior.project_id<>p_project_id OR prior.fingerprint<>receipt OR prior.result_revision<>p_expected_revision THEN
      RAISE EXCEPTION 'Task request key already used.' USING ERRCODE='BW409';
    END IF;
    RETURN p_task_id;
  END IF;
  PERFORM bw_projects_private.lock_task_milestone(p_project_id,p_task_id);
  SELECT * INTO task FROM public.project_tasks WHERE id=p_task_id AND project_id=p_project_id AND task_kind='client' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found.' USING ERRCODE='P0002'; END IF;
  IF task.client_revision<>p_expected_revision THEN
    RAISE EXCEPTION 'Task changed. Refresh before deleting.' USING ERRCODE='40001';
  END IF;
  INSERT INTO bw_projects_private.requests(actor_profile_id,request_id,project_id,task_id,fingerprint,result_revision)
  VALUES(actor,p_request_id,p_project_id,NULL,receipt,p_expected_revision)
  ON CONFLICT (actor_profile_id,request_id) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task request key already used.' USING ERRCODE='BW409'; END IF;
  -- Retire earlier keys before the cascade. A delayed create retry must
  -- conflict with the empty fingerprint instead of recreating the task.
  UPDATE bw_projects_private.requests SET task_id=NULL, fingerprint='{}'::jsonb
  WHERE task_id=task.id;
  DELETE FROM public.project_tasks WHERE id=task.id;
  RETURN task.id;
END;
$$;
$definition$;
  GRANT CREATE ON SCHEMA public TO bw_projects_task_executor;
  ALTER FUNCTION public.delete_project_client_task(uuid,uuid,uuid,integer) OWNER TO bw_projects_task_executor;
  REVOKE CREATE ON SCHEMA public FROM bw_projects_task_executor;
  REVOKE ALL ON FUNCTION public.delete_project_client_task(uuid,uuid,uuid,integer) FROM PUBLIC,anon,service_role;
  GRANT EXECUTE ON FUNCTION public.delete_project_client_task(uuid,uuid,uuid,integer) TO authenticated;
END;
$migration$;
