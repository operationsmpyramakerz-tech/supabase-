-- Phase 8: opt-in electronic approval of one SAVED Purchase Requisition.
-- Existing PR save/export, order status, and historical approvals are untouched.
-- No page grants, rule revisions, background jobs or approvals are created.
BEGIN;
DO $$ BEGIN
 IF to_regclass('public.erp_purchase_requisitions') IS NULL
 OR to_regclass('erp_approvals_private.settings_actions') IS NULL
 OR to_regprocedure('public.erp_approval_page_access_v1(text,text)') IS NULL THEN
  RAISE EXCEPTION 'Install the existing PR persistence and Signature Approvals phases 1–7 first.';
 END IF;
END $$;
LOCK TABLE public.app_pages IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
SELECT 'pr-electronic-approval','Purchase Requisition Approvals','/next/operations-orders/purchase-requisition/approval','Approvals',993,true,true,false
WHERE NOT EXISTS(SELECT 1 FROM public.app_pages WHERE page_key='pr-electronic-approval');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.app_pages WHERE page_key='pr-electronic-approval'
 AND route_path='/next/operations-orders/purchase-requisition/approval' AND is_active IS TRUE AND is_assignable IS TRUE AND visible_in_sidebar IS FALSE)<>1 THEN
  RAISE EXCEPTION 'Conflicting PR approval page configuration.';
 END IF;
END $$;
INSERT INTO erp_approvals_private.settings_actions(action_key,title,module_label,display_order)
VALUES('orders.operations.purchase_requisition','Purchase Requisition','Operations Orders',45)
ON CONFLICT(action_key) DO NOTHING;

-- Pilot requires an explicit, live page grant and existing all-scope view +
-- export features. Role/admin aliases never grant access, and the pilot may
-- not widen Own/Team scope. View access alone cannot change a cycle.
CREATE OR REPLACE FUNCTION erp_approvals_private.pr_access_v1(p_actor text,p_write boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT coalesce(p_actor ~ '^[A-Za-z0-9_-]{1,128}$',false) THEN RETURN false; END IF;
 RETURN erp_approvals_private.review_grants_v1(p_actor,ARRAY['orders.operations.view','orders.operations.export'])
 AND EXISTS (SELECT 1 FROM public.team_member_page_access g JOIN public.app_pages p ON p.id::text=g.page_id::text
  WHERE g.team_member_id::text=p_actor AND g.is_enabled IS TRUE AND p.is_active IS TRUE AND p.is_assignable IS TRUE
   AND p.page_key='pr-electronic-approval' AND p.route_path='/next/operations-orders/purchase-requisition/approval'
   AND lower(btrim(g.access_level::text)) IN ('view','edit','admin')
   AND (p_write IS NOT TRUE OR lower(btrim(g.access_level::text)) IN ('edit','admin')));
END $$;
CREATE OR REPLACE FUNCTION public.erp_pr_approval_access_v1(p_actor text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT erp_approvals_private.pr_access_v1(p_actor,false)
$$;

-- Scope and material are obtained only from the live, exact single-order
-- saved document. The PR owner is whoever explicitly submits it, NOT the
-- editable requester name or the owner of the underlying order.
CREATE OR REPLACE FUNCTION erp_approvals_private.pr_source_v1(p_number text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH s AS (SELECT erp_approvals_private.review_source_v1(p_number) AS val),
 p AS (SELECT form_data,order_numbers FROM public.erp_purchase_requisitions
   WHERE order_key='ORD-'||p_number AND order_numbers=ARRAY[p_number::bigint])
 SELECT CASE WHEN (s.val->>'valid')::boolean IS TRUE
  AND (s.val->>'count')::int=(s.val->>'active')::int
  AND s.val->>'action'='orders.review.request_products'
  AND jsonb_typeof(p.form_data)='object'
  AND jsonb_typeof(p.form_data->'items')='array'
  AND length(btrim(coalesce(p.form_data->>'prNumber',''))) BETWEEN 1 AND 250
  THEN jsonb_build_object('orderNumber',p_number,'sourceOwner',s.val->>'owner',
   'source',s.val->'document','form',p.form_data) ELSE NULL END FROM s CROSS JOIN p
$$;

CREATE OR REPLACE FUNCTION public.erp_pr_approval_v1(
 p_number text,p_actor text,p_actor_name text,p_operation text,
 p_request text DEFAULT NULL,p_revision text DEFAULT NULL,p_signature text DEFAULT NULL,
 p_decision text DEFAULT NULL,p_reason text DEFAULT NULL,p_confirmed boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a constant text:='orders.operations.purchase_requisition';
 r erp_approvals_private.requests%ROWTYPE; doc jsonb; policy jsonb; result jsonb; details jsonb;
 subject text; owner_id text; revision text; signature_id text; can_write boolean; can_submit boolean; can_act boolean;
 cert jsonb; signer_count int; n int; approvers jsonb;
BEGIN
 IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$' AND p_operation IN ('read','submit','decide','certificate','center'),false)
 OR NOT erp_approvals_private.valid_actor_v1(p_actor,p_actor_name) THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 IF NOT erp_approvals_private.pr_access_v1(p_actor,p_operation IN ('submit','decide')) THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 subject:='pr:'||p_number;
 -- Take the existing source-adapter per-order lock on writes only. Lock the
 -- PR row before taking the snapshot; no locks are added to ordinary saves.
 IF p_operation IN ('submit','decide') THEN
  PERFORM erp_approvals_private.review_lock_v1(p_number);
  PERFORM 1 FROM public.erp_purchase_requisitions WHERE order_key='ORD-'||p_number FOR SHARE;
 END IF;
 doc:=erp_approvals_private.pr_source_v1(p_number);
 IF doc IS NULL THEN RETURN erp_approvals_private.error_v1('pr_saved_required'); END IF;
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
 can_write:=erp_approvals_private.pr_access_v1(p_actor,true);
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
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(approvers) z WHERE NOT erp_approvals_private.pr_access_v1(z->>'memberId',true)) THEN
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
  RETURN jsonb_build_object('ok',true,'document',doc,'certificate',jsonb_build_object('orderNumber',p_number,'actionKey',a,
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
REVOKE ALL ON FUNCTION erp_approvals_private.pr_access_v1(text,boolean),erp_approvals_private.pr_source_v1(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_pr_approval_access_v1(text),public.erp_pr_approval_v1(text,text,text,text,text,text,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_pr_approval_access_v1(text),public.erp_pr_approval_v1(text,text,text,text,text,text,text,text,text,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
