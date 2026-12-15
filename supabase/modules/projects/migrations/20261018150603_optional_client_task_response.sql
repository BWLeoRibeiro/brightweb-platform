-- A client can declare work ready for review without a written answer.
-- Keep submissions immutable and retain the existing executor ownership, grants,
-- authorization, revision checks and staff acceptance boundary.
DO $migration$
BEGIN
  ALTER TABLE bw_projects_private.submissions DROP CONSTRAINT submissions_response_check;
  ALTER TABLE bw_projects_private.submissions ADD CONSTRAINT submissions_response_check CHECK (length(btrim(response))<=20000);
  EXECUTE $definition$
CREATE OR REPLACE FUNCTION public.act_on_current_client_project_task(p_project_id uuid,p_task_id uuid,p_request_id uuid,p_expected_revision integer,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid; task public.project_tasks%ROWTYPE; org uuid; fingerprint jsonb; prior bw_projects_private.requests%ROWTYPE;
BEGIN
 SELECT client_organization_id INTO org FROM public.project_tasks WHERE id=p_task_id AND project_id=p_project_id AND task_kind='client';
 actor:=bw_projects_private.lock_actor(p_project_id,false,org);
 IF p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<0 OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION 'Invalid client action.' USING ERRCODE='22023'; END IF;
 IF p_action IS NULL OR p_action NOT IN ('start','submit') OR (p_action='start' AND p_input<>'{}'::jsonb)
 OR (p_action='submit' AND (NOT p_input ? 'response' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k<>'response')
   OR jsonb_typeof(p_input->'response') IS DISTINCT FROM 'string' OR length(p_input->>'response')>20000)) THEN
   RAISE EXCEPTION 'Invalid client action.' USING ERRCODE='22023'; END IF;
 BEGIN
   PERFORM bw_projects_private.lock_client(p_project_id,org,actor);
 EXCEPTION WHEN invalid_parameter_value THEN
   RAISE EXCEPTION 'Task access denied.' USING ERRCODE='42501';
 END;
 PERFORM bw_projects_private.lock_task_milestone(p_project_id,p_task_id);
 SELECT * INTO task FROM public.project_tasks WHERE id=p_task_id AND project_id=p_project_id AND task_kind='client' FOR UPDATE;
 IF NOT FOUND OR task.client_organization_id IS DISTINCT FROM org OR NOT bw_projects_private.task_visible(p_task_id,actor) THEN
   RAISE EXCEPTION 'Task access denied.' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM bw_projects_private.task_bindings WHERE task_id=task.id AND profile_id=actor FOR SHARE;
 fingerprint:=jsonb_build_object('projectId',p_project_id,'taskId',p_task_id,'expectedRevision',p_expected_revision,'action',p_action,'input',p_input);
 SELECT * INTO prior FROM bw_projects_private.requests WHERE actor_profile_id=actor AND request_id=p_request_id;
 IF FOUND THEN
   IF prior.fingerprint IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'Task request key already used.' USING ERRCODE='BW409'; END IF;
   RETURN bw_projects_private.task_json(task.id,false);
 END IF;
 IF task.client_revision<>p_expected_revision OR task.client_workflow NOT IN ('open','in_progress','returned') OR (p_action='start' AND task.client_workflow='in_progress') THEN
   RAISE EXCEPTION 'Task changed. Refresh before acting.' USING ERRCODE='40001'; END IF;
 IF p_action='submit' THEN
   INSERT INTO bw_projects_private.submissions(task_id,sequence,task_revision,publication_generation,response,submitted_by_profile_id)
   VALUES(task.id,task.client_submission_sequence+1,task.client_revision+1,task.client_generation,CASE WHEN btrim(p_input->>'response')='' THEN '' ELSE p_input->>'response' END,actor);
 END IF;
 UPDATE public.project_tasks SET client_workflow=CASE WHEN p_action='submit' THEN 'submitted' ELSE 'in_progress' END,status='in_progress',
   client_revision=client_revision+1,client_submission_sequence=client_submission_sequence+CASE WHEN p_action='submit' THEN 1 ELSE 0 END,
   client_review_feedback=CASE WHEN p_action='submit' THEN NULL ELSE client_review_feedback END,
   client_reviewed_sequence=CASE WHEN p_action='submit' THEN NULL ELSE client_reviewed_sequence END WHERE id=task.id;
 INSERT INTO bw_projects_private.requests(actor_profile_id,request_id,project_id,task_id,fingerprint,result_revision)
 SELECT actor,p_request_id,p_project_id,task.id,fingerprint,client_revision FROM public.project_tasks WHERE id=task.id;
 RETURN bw_projects_private.task_json(task.id,false);
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'Task request key already used.' USING ERRCODE='BW409';
END;
$$;
$definition$;
END
$migration$;
