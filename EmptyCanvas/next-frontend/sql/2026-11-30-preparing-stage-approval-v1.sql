-- Phase 10: opt-in electronic approval of saved project stage closure records.
-- No closure, stage status, existing grants, documents or approval rules are modified.
BEGIN;
DO $$ BEGIN
 IF to_regclass('public.erp_preparing_project_stage_closures') IS NULL
 OR to_regclass('public.erp_preparing_projects') IS NULL
 OR to_regprocedure('public.erp_maintenance_report_approval_access_v1(text)') IS NULL THEN
  RAISE EXCEPTION 'Install ERP Project Preparing and Signature Approval phases 1–9 first.';
 END IF;
END $$;
LOCK TABLE public.app_pages IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
SELECT 'preparing-stage-approvals','Project Stage Approvals','/next/projects-preparing/approval','Approvals',995,true,true,false
WHERE NOT EXISTS(SELECT 1 FROM public.app_pages WHERE page_key='preparing-stage-approvals');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.app_pages WHERE page_key='preparing-stage-approvals'
 AND route_path='/next/projects-preparing/approval' AND is_active IS TRUE AND is_assignable IS TRUE AND visible_in_sidebar IS FALSE)<>1 THEN
  RAISE EXCEPTION 'Conflicting Project Stage Approvals page configuration.';
 END IF;
END $$;
INSERT INTO erp_approvals_private.settings_actions(action_key,title,module_label,display_order)
VALUES('preparing.stage_close','Stage closing','Projects Preparing',80)
ON CONFLICT(action_key) DO NOTHING;

-- Opt-in, exact page grants AND enforced all-scope stage rights; no implicit
-- admin access. A pilot grant cannot replace an existing Projects Preparing grant.
CREATE OR REPLACE FUNCTION erp_approvals_private.preparing_stage_approval_access_v1(p_actor text,p_stage text,p_write boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE stage_permission text;
BEGIN
 IF NOT coalesce(p_actor ~ '^[A-Za-z0-9_-]{1,128}$' AND p_stage IN ('intake','testing','warehouse','production','boxes','cartons'),false) THEN RETURN false; END IF;
 IF NOT erp_approvals_private.review_grants_v1(p_actor,ARRAY['preparing.view']) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.erp_member_feature_grants g WHERE g.team_member_id=p_actor AND g.permission_key='preparing.stages.__granular' AND g.is_allowed IS TRUE) THEN
  stage_permission:='preparing.stage.'||p_stage;
 ELSE stage_permission:=CASE WHEN p_stage='warehouse' THEN 'preparing.warehouse_receive' ELSE 'preparing.stage_update' END;
 END IF;
 RETURN erp_approvals_private.review_grants_v1(p_actor,ARRAY[stage_permission])
 AND EXISTS (SELECT 1 FROM public.team_member_page_access g JOIN public.app_pages p ON p.id::text=g.page_id::text
  WHERE g.team_member_id::text=p_actor AND g.is_enabled IS TRUE AND p.is_active IS TRUE
   AND p.page_key='projects-preparing' AND p.route_path='/next/projects-preparing'
   AND lower(btrim(g.access_level::text)) IN ('view','edit','admin'))
 AND EXISTS (SELECT 1 FROM public.team_member_page_access g JOIN public.app_pages p ON p.id::text=g.page_id::text
  WHERE g.team_member_id::text=p_actor AND g.is_enabled IS TRUE AND p.is_active IS TRUE AND p.is_assignable IS TRUE
   AND p.page_key='preparing-stage-approvals' AND p.route_path='/next/projects-preparing/approval'
   AND lower(btrim(g.access_level::text)) IN ('view','edit','admin')
   AND (p_write IS NOT TRUE OR lower(btrim(g.access_level::text)) IN ('edit','admin')));
END $$;
CREATE OR REPLACE FUNCTION public.erp_preparing_stage_approval_access_v1(p_actor text,p_stage text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT erp_approvals_private.preparing_stage_approval_access_v1(p_actor,p_stage,false)
$$;

-- The revision binds the saved closure record, including identity, timestamps,
-- and exact immutable-by-application storage references. It is NOT a hash of
-- file contents or a cryptographic signature of the original PDFs/images.
CREATE OR REPLACE FUNCTION erp_approvals_private.preparing_stage_approval_source_v1(p_project text,p_stage text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('reportKind','saved-project-stage-closure-v1',
  'projectId',p.id::text,'projectName',p.name,'stage',c.stage_key,
  'closedById',c.closed_by_id,'closedByName',c.closed_by_name,'closedAt',c.closed_at,'documents',c.documents)
 FROM public.erp_preparing_project_stage_closures c
 JOIN public.erp_preparing_projects p ON p.id=c.project_id
 WHERE p.id::text=p_project AND c.stage_key=p_stage AND p.deleted_at IS NULL
 AND jsonb_typeof(c.documents)='array' AND jsonb_array_length(c.documents) BETWEEN 1 AND 250
$$;

CREATE OR REPLACE FUNCTION public.erp_preparing_stage_approval_v1(
 p_project text,p_stage text,p_actor text,p_actor_name text,p_operation text,
 p_request text DEFAULT NULL,p_revision text DEFAULT NULL,p_signature text DEFAULT NULL,
 p_decision text DEFAULT NULL,p_reason text DEFAULT NULL,p_confirmed boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a constant text:='preparing.stage_close';
 r erp_approvals_private.requests%ROWTYPE; doc jsonb; policy jsonb; result jsonb; details jsonb;
 subject text; owner_id text; revision text; signature_id text; can_write boolean; can_submit boolean; can_act boolean;
 cert jsonb; signer_count int; n int; approvers jsonb;
BEGIN
 IF NOT coalesce(p_project ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' AND p_stage IN ('intake','testing','warehouse','production','boxes','cartons') AND p_operation IN ('read','submit','decide','certificate','center'),false)
 OR NOT erp_approvals_private.valid_actor_v1(p_actor,p_actor_name) THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 IF NOT erp_approvals_private.preparing_stage_approval_access_v1(p_actor,p_stage,p_operation IN ('submit','decide')) THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 subject:='stage-closure:'||p_project||':'||p_stage;
 -- Lock this approval subject and saved source on writes. Never close,
 -- reopen, or modify a preparing stage or its uploaded documents here.
 IF p_operation IN ('submit','decide') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-stage-approval:'||subject,0));
  PERFORM 1 FROM public.erp_preparing_projects WHERE id=p_project::uuid FOR SHARE;
  PERFORM 1 FROM public.erp_preparing_project_stage_closures WHERE project_id=p_project::uuid AND stage_key=p_stage FOR SHARE;
 END IF;
 doc:=erp_approvals_private.preparing_stage_approval_source_v1(p_project,p_stage);
 IF doc IS NULL THEN RETURN erp_approvals_private.error_v1('stage_closure_required'); END IF;
 IF p_operation='center' THEN
  -- Metadata check for a specific historical cycle; never exposes a form or ink.
  IF p_request !~ '^[1-9][0-9]{0,18}$' OR p_request IS NULL THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
  IF NOT EXISTS(SELECT 1 FROM erp_approvals_private.requests q WHERE q.id::text=p_request AND q.action_key=a AND q.subject_key=subject
    AND (q.owner_member_id=p_actor OR EXISTS(SELECT 1 FROM erp_approvals_private.assignments z WHERE z.request_id=q.id AND z.member_id=p_actor))) THEN
   RETURN erp_approvals_private.error_v1('not_found');
  END IF;
  SELECT * INTO r FROM erp_approvals_private.requests q WHERE q.id::text=p_request AND q.action_key=a AND q.subject_key=subject;
  RETURN jsonb_build_object('ok',true,'stale',r.superseded_at IS NULL AND r.status IN ('pending','approved')
   AND r.document_revision<>erp_approvals_private.revision_v1(r.owner_member_id,doc));
 END IF;
 SELECT * INTO r FROM erp_approvals_private.requests q WHERE q.action_key=a AND q.subject_key=subject AND q.superseded_at IS NULL;
 IF r.id IS NOT NULL AND p_actor<>r.owner_member_id AND NOT EXISTS(SELECT 1 FROM erp_approvals_private.assignments z WHERE z.request_id=r.id AND z.member_id=p_actor) THEN
  RETURN erp_approvals_private.error_v1('not_found');
 END IF;
 owner_id:=coalesce(r.owner_member_id,p_actor);
 IF NOT erp_approvals_private.valid_document_v1(owner_id,doc) THEN RETURN erp_approvals_private.error_v1('invalid_document'); END IF;
 revision:=erp_approvals_private.revision_v1(owner_id,doc);
 can_write:=erp_approvals_private.preparing_stage_approval_access_v1(p_actor,p_stage,true);
 -- Only a new request reads the current rule. In-flight cycles keep the exact
 -- original reviewer list even if administrators later turn the rule off.
 IF r.id IS NULL THEN
  policy:=erp_approvals_private.settings_current_v1(a);
 ELSE policy:=r.workflow_snapshot; END IF;
 can_submit:=can_write AND owner_id=p_actor AND
   (CASE WHEN r.id IS NULL THEN coalesce((policy->>'requireSignature')::boolean,false)
      ELSE r.status='returned' OR (r.status IN ('pending','approved') AND r.document_revision<>revision) END);
 can_act:=can_write AND r.id IS NOT NULL AND r.status='pending'
   AND r.document_revision=revision AND erp_approvals_private.can_decide_v1(r.id,p_actor);
 SELECT id::text INTO signature_id FROM erp_signatures_private.versions WHERE member_id=p_actor ORDER BY id DESC LIMIT 1;
 IF p_operation='submit' THEN
  IF NOT can_submit OR p_confirmed IS NOT TRUE OR p_revision IS DISTINCT FROM revision OR p_request IS DISTINCT FROM r.id::text THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  approvers:=policy->'approvers';
  -- A configured but inaccessible approver would strand any new cycle.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(approvers) z WHERE NOT erp_approvals_private.preparing_stage_approval_access_v1(z->>'memberId',p_stage,true)) THEN
   RETURN erp_approvals_private.error_v1('approver_access_required');
  END IF;
  IF r.id IS NULL THEN
   policy:=jsonb_build_object('mode',policy->>'mode','approvers',approvers,'policyRevision',policy->>'revision');
  END IF;
  RETURN public.erp_approval_start_v1(a,subject,owner_id,p_actor,p_actor_name,doc,policy,r.id::text,
   CASE WHEN r.id IS NULL OR r.status='returned' THEN 'submit' ELSE 'reconcile' END);
 ELSIF p_operation='decide' THEN
  IF NOT can_act OR p_request IS DISTINCT FROM r.id::text OR p_revision IS DISTINCT FROM revision THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  RETURN public.erp_approval_decide_v1(p_request,a,subject,p_actor,p_actor_name,p_decision,p_reason,p_confirmed,p_revision,p_signature,owner_id,doc);
 ELSIF p_operation='certificate' THEN
  IF r.id IS NULL OR r.status<>'approved' OR r.document_revision<>revision OR p_revision IS DISTINCT FROM revision THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  SELECT count(*) INTO n FROM erp_approvals_private.assignments z WHERE z.request_id=r.id;
  SELECT count(*),jsonb_agg(jsonb_build_object('name',d.actor_name,'decidedAt',d.decided_at,'version',d.signature_version_id::text,
    'ordinal',z.ordinal,'png',v.png_base64,'digest',d.signature_sha256) ORDER BY z.ordinal)
   INTO signer_count,cert FROM erp_approvals_private.decisions d
   JOIN erp_approvals_private.assignments z ON z.request_id=d.request_id AND z.member_id=d.actor_member_id
   JOIN erp_signatures_private.versions v ON v.id=d.signature_version_id AND v.member_id=d.actor_member_id AND v.sha256=d.signature_sha256
   WHERE d.request_id=r.id AND d.decision='approve' AND d.document_revision=r.document_revision;
  IF signer_count<>(CASE WHEN r.workflow_mode='single' THEN 1 ELSE n END) OR signer_count<1 THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  RETURN jsonb_build_object('ok',true,'document',doc,'certificate',jsonb_build_object('orderNumber',p_project||':'||p_stage,'actionKey',a,
    'cycle',r.cycle_number,'mode',r.workflow_mode,'closedAt',r.closed_at,'revision',revision,'signatures',cert));
 END IF;
 IF r.id IS NOT NULL THEN
  result:=public.erp_approval_get_v1(r.id::text,a,subject,p_actor,false,false,owner_id,doc);
  IF result->>'ok'<>'true' THEN RETURN result; END IF;
  details:=result->'request';
 END IF;
 RETURN jsonb_build_object('ok',true,'document',doc,'currentRevision',revision,
  'ruleEnabled',CASE WHEN r.id IS NULL THEN coalesce((policy->>'requireSignature')::boolean,false) ELSE true END,
  'request',details,'canSubmit',can_submit,'canAct',can_act,'signatureVersion',CASE WHEN can_act THEN signature_id ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION erp_approvals_private.preparing_stage_approval_access_v1(text,text,boolean),erp_approvals_private.preparing_stage_approval_source_v1(text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_preparing_stage_approval_access_v1(text,text),public.erp_preparing_stage_approval_v1(text,text,text,text,text,text,text,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_preparing_stage_approval_access_v1(text,text),public.erp_preparing_stage_approval_v1(text,text,text,text,text,text,text,text,text,text,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
