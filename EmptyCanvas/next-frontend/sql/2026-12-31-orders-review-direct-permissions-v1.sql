-- Orders Review authorization comes from current explicit grants and the
-- selected owner scope. No global approver roster or bulk grant is required.
-- Existing completed signatures are untouched. A pending legacy workflow
-- is superseded only when an authorized reviewer explicitly confirms.
BEGIN;
DO $$ BEGIN
 IF to_regprocedure('public.erp_orders_review_required_sign_v1(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean)') IS NULL
 OR to_regprocedure('erp_approvals_private.required_review_write_guard_v1()') IS NULL THEN
  RAISE EXCEPTION 'Install prior Orders Review signature migrations first.';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.erp_orders_review_direct_sign_v1(
 p_number text,p_action text,p_actor text,p_actor_name text,p_operation text,
 p_request text DEFAULT NULL,p_revision text DEFAULT NULL,p_signature text DEFAULT NULL,
 p_decision text DEFAULT NULL,p_reason text DEFAULT NULL,p_confirmed boolean DEFAULT false,
 p_allow_review boolean DEFAULT false,p_allow_own boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
 s jsonb; r erp_approvals_private.requests%ROWTYPE; next_r erp_approvals_private.requests%ROWTYPE;
 workflow jsonb; preview_revision text; latest_signature text; result jsonb;
 owner_name text; review_view boolean; can_act boolean; actor_name text;
BEGIN
 IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$' AND p_action IN
    ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
    AND p_operation IN ('read','decide','resubmit'),false)
    OR NOT erp_approvals_private.valid_actor_v1(p_actor,p_actor_name)
 THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 IF p_operation<>'read' THEN
   LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
   PERFORM erp_approvals_private.review_lock_v1(p_number);
 END IF;
 r:=erp_approvals_private.review_current_v1(p_number);
 s:=erp_approvals_private.review_source_v1(p_number);
 IF (s->>'count')::int=0 OR s->>'action' IS DISTINCT FROM p_action THEN
   RETURN erp_approvals_private.error_v1('not_found');
 END IF;
 -- Existing closed/returned cycles and owner resubmissions keep their
 -- original audit and access rules. A re-submitted pending cycle uses the
 -- new authorization on its next decision, regardless of saved roster.
 IF (r.id IS NOT NULL AND r.status<>'pending') OR p_operation='resubmit' THEN
   IF p_operation='decide' THEN RETURN erp_approvals_private.error_v1('request_closed'); END IF;
   RETURN public.erp_orders_review_sign_v1(p_number,p_action,p_actor,p_actor_name,p_operation,
      p_request,p_revision,p_signature,p_decision,p_reason,p_confirmed,p_allow_review,p_allow_own);
 END IF;
 review_view:=p_allow_review IS TRUE AND erp_approvals_private.review_grants_v1(p_actor,
    ARRAY['orders.review.view','orders.review.view_details'])
    AND EXISTS(SELECT 1 FROM public.team_member_sv_schools j WHERE j.team_member_id::text=p_actor
        AND j.visible_team_member_id::text=s->>'owner');
 IF NOT review_view THEN
   IF p_operation='read' AND r.id IS NOT NULL AND p_allow_own IS TRUE AND p_actor=s->>'owner' THEN
     RETURN public.erp_orders_review_sign_v1(p_number,p_action,p_actor,p_actor_name,p_operation,
       p_request,p_revision,p_signature,p_decision,p_reason,p_confirmed,p_allow_review,p_allow_own);
   END IF;
   -- No metadata for someone outside the selected owner scope.
   IF p_operation='read' THEN RETURN jsonb_build_object('ok',true,'legacy',false,'restricted',true); END IF;
   RETURN erp_approvals_private.error_v1('not_found');
 END IF;
 IF p_operation='read' AND r.id IS NULL AND ((s->>'active')::int=0 OR (s->>'approved')::boolean OR (s->>'rejected')::boolean) THEN
   -- Historic request-products without a signed cycle retain their legacy
   -- display/edit policy; other historic order types are read-only.
   RETURN jsonb_build_object('ok',true,'legacy',p_action='orders.review.request_products','historical',p_action<>'orders.review.request_products');
 END IF;
 -- Proposal-created product orders retain their existing separate flow.
 IF p_operation='read' AND r.id IS NULL AND p_action='orders.review.request_products'
   AND EXISTS(SELECT 1 FROM public.orders o WHERE o.order_number::text=p_number AND NOT erp_approvals_private.review_archived_v1(o.status::text))
   AND NOT EXISTS(SELECT 1 FROM public.orders o WHERE o.order_number::text=p_number AND NOT erp_approvals_private.review_archived_v1(o.status::text)
     AND coalesce(o.issue_description::text,'') !~* '^\s*created from proposal:') THEN
   RETURN jsonb_build_object('ok',true,'legacy',true);
 END IF;
 IF (s->>'valid')::boolean IS NOT TRUE OR (s->>'pending')::boolean IS NOT TRUE OR (s->>'active')::int<1
    OR (r.id IS NOT NULL AND (r.action_key<>p_action OR r.owner_member_id<>s->>'owner' OR r.document_snapshot<>s->'document')) THEN
   RETURN erp_approvals_private.error_v1('forbidden_or_stale');
 END IF;
 can_act:=erp_approvals_private.review_grants_v1(p_actor,ARRAY['orders.review.approve']);
 IF NOT can_act THEN
   IF p_operation='read' THEN RETURN jsonb_build_object('ok',true,'legacy',false,'restricted',true); END IF;
   RETURN erp_approvals_private.error_v1('forbidden_or_stale');
 END IF;
 IF p_operation='read' AND p_request IS NOT NULL AND p_request IS DISTINCT FROM r.id::text THEN
   RETURN jsonb_build_object('ok',true,'legacy',false,'historical',true);
 END IF;
 IF p_operation='decide' THEN
   -- Hold the scope and feature-profile locks while confirming. Also lock
   -- the active member row so deactivation cannot race with the decision.
   PERFORM 1 FROM public.team_member_sv_schools j WHERE j.team_member_id::text=p_actor
        AND j.visible_team_member_id::text=s->>'owner' FOR SHARE;
   IF NOT FOUND THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 END IF;
 SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160) INTO actor_name
 FROM public.team_members m WHERE m.id::text=p_actor AND coalesce(to_jsonb(m)->>'is_active','true')<>'false' FOR SHARE;
 IF actor_name IS NULL THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
 workflow:=jsonb_build_object('mode','single','approvers',jsonb_build_array(jsonb_build_object('memberId',p_actor,'label',left(actor_name,120))),
    'policyRevision','direct-review-permission-v1');
 preview_revision:=erp_approvals_private.revision_v1(s->>'owner',jsonb_build_object(
   'document',s->'document','workflow',workflow,'order',p_number,'action',p_action,'previousRequest',r.id::text));
 IF p_operation='read' THEN
   SELECT v.id::text INTO latest_signature FROM erp_signatures_private.versions v WHERE v.member_id=p_actor ORDER BY v.id DESC LIMIT 1;
   RETURN jsonb_build_object('ok',true,'legacy',false,'canAct',true,'canResubmit',false,
     'signatureVersion',latest_signature,'currentRevision',preview_revision,'document',s->'document',
     'request',jsonb_build_object('id',r.id::text,'status','pending','documentRevision',preview_revision,
     'cycle',coalesce(r.cycle_number+1,1),'approvedCount',0,'requiredCount',1,
     'assignments',jsonb_build_array(jsonb_build_object('ordinal',1,'label',left(actor_name,120),'stageStatus','pending')),
     'decisions','[]'::jsonb));
 END IF;
 IF p_confirmed IS DISTINCT FROM true THEN RETURN erp_approvals_private.error_v1('confirmation_required'); END IF;
 IF p_request IS DISTINCT FROM r.id::text OR p_revision IS DISTINCT FROM preview_revision THEN
   RETURN erp_approvals_private.error_v1('revision_changed');
 END IF;
 IF NOT coalesce(p_decision IN ('approve','return','reject'),false)
   OR (p_decision='approve' AND p_reason IS NOT NULL)
   OR (p_decision<>'approve' AND p_signature IS NOT NULL)
 THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 IF NOT erp_approvals_private.valid_document_v1(s->>'owner',s->'document') THEN
   RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160) INTO owner_name
 FROM public.team_members m WHERE m.id::text=s->>'owner';
 IF owner_name IS NULL THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 BEGIN
   IF r.id IS NULL THEN
     result:=public.erp_approval_start_v1(p_action,'order:'||p_number,s->>'owner',p_actor,actor_name,
         s->'document',workflow,NULL,'submit');
     IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE SQLSTATE 'PBR01'; END IF;
     SELECT * INTO next_r FROM erp_approvals_private.requests WHERE id=(result#>>'{request,id}')::bigint;
   ELSE
     -- The engine intentionally treats equal documents as a no-op. A policy
     -- transition needs a separate cycle even without a material edit.
     -- Keep every old assignment, decision, signature and event intact.
     PERFORM pg_advisory_xact_lock(hashtextextended('erp-approval-subject:'||p_action||':order:'||p_number,0));
     UPDATE erp_approvals_private.requests SET superseded_at=clock_timestamp()
       WHERE id=r.id AND status='pending' AND superseded_at IS NULL;
     IF NOT FOUND THEN result:=erp_approvals_private.error_v1('request_changed'); RAISE SQLSTATE 'PBR01'; END IF;
     INSERT INTO erp_approvals_private.requests(action_key,subject_key,cycle_number,previous_request_id,owner_member_id,
       document_snapshot,document_revision,workflow_mode,workflow_snapshot,created_by_member_id)
     VALUES(p_action,'order:'||p_number,r.cycle_number+1,r.id,s->>'owner',s->'document',
       erp_approvals_private.revision_v1(s->>'owner',s->'document'),'single',workflow,p_actor) RETURNING * INTO next_r;
     INSERT INTO erp_approvals_private.assignments(request_id,member_id,ordinal,label)
       VALUES(next_r.id,p_actor,1,left(actor_name,120));
     INSERT INTO erp_approvals_private.events(request_id,event_type,actor_member_id,actor_name,data)
       VALUES(r.id,'superseded',p_actor,actor_name,jsonb_build_object('replacementRequestId',next_r.id::text,'previousStatus',r.status,'reason','direct-review-permission-v1')),
             (next_r.id,'resubmitted',p_actor,actor_name,jsonb_build_object('previousRequestId',r.id::text,'revision',next_r.document_revision,'operation','direct-review-permission-v1'));
   END IF;
   result:=public.erp_approval_decide_v1(next_r.id::text,p_action,'order:'||p_number,p_actor,actor_name,p_decision,p_reason,
     p_confirmed,next_r.document_revision,p_signature,s->>'owner',s->'document');
   IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE SQLSTATE 'PBR01'; END IF;
   IF result#>>'{request,status}' IN ('approved','rejected') THEN
     UPDATE public.orders SET sv_approval=CASE WHEN result#>>'{request,status}'='approved' THEN 'Approved' ELSE 'Rejected' END,
       rejected_reason=CASE WHEN result#>>'{request,status}'='rejected' THEN btrim(p_reason) ELSE NULL END,status='In progress'
       WHERE order_number::text=p_number AND NOT erp_approvals_private.review_archived_v1(status::text);
   END IF;
   RETURN jsonb_build_object('ok',true,'status',result#>>'{request,status}');
 EXCEPTION WHEN SQLSTATE 'PBR01' THEN
   -- Failure rolls back both the new cycle and any supersession.
   RETURN result;
 END;
END $f$;

-- New orders are enrolled on confirmed decision, not against a saved roster.
-- Keep the original sync implementation (including amendment handling) for
-- any already enrolled number, including attempted re-use of a historic ID.
CREATE OR REPLACE FUNCTION erp_approvals_private.review_insert_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE n text; is_new boolean; r erp_approvals_private.requests%ROWTYPE;
BEGIN
 FOR n IN SELECT DISTINCT x.order_number::text FROM review_inserted x WHERE x.order_number IS NOT NULL ORDER BY 1 LOOP
   SELECT NOT EXISTS(SELECT 1 FROM public.orders o WHERE o.order_number::text=n
      AND NOT EXISTS(SELECT 1 FROM review_inserted i WHERE i.id=o.id)) INTO is_new;
   PERFORM erp_approvals_private.review_lock_v1(n);
   r:=erp_approvals_private.review_current_v1(n);
   IF r.id IS NOT NULL THEN PERFORM erp_approvals_private.review_sync_v1(n,is_new,false); END IF;
 END LOOP;
 RETURN NULL;
END $f$;

-- Expand the existing mandatory-review guard to Request Products. This
-- blocks stale clients and direct unsigned status edits while leaving
-- already completed historical orders and other modules unchanged.
CREATE OR REPLACE FUNCTION erp_approvals_private.required_review_write_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_approvals_private.requests%ROWTYPE; action text; old_data jsonb; new_data jsonb;
BEGIN
 action:=erp_approvals_private.review_action_v1(OLD.order_type::text);
 IF action IS NULL
    OR (action='orders.review.request_products' AND coalesce(OLD.issue_description::text,'') ~* '^\s*created from proposal:')
    OR NOT erp_approvals_private.review_pending_v1(OLD.status::text,OLD.sv_approval::text) THEN RETURN NEW; END IF;
 IF NEW.order_type IS DISTINCT FROM OLD.order_type OR NEW.order_number IS DISTINCT FROM OLD.order_number THEN
   RAISE EXCEPTION 'A pending signed review cannot change its order number or type.' USING ERRCODE='23514';
 END IF;
 old_data:=to_jsonb(OLD); new_data:=to_jsonb(NEW);
 IF (erp_approvals_private.review_pending_v1(NEW.status::text,NEW.sv_approval::text)
     OR (erp_approvals_private.review_archived_v1(NEW.status::text) AND OLD.sv_approval IS NOT DISTINCT FROM NEW.sv_approval))
   AND coalesce(NEW.quantity_received_by_operations,0)=coalesce(OLD.quantity_received_by_operations,0)
   AND (new_data->'order_receipt') IS NOT DISTINCT FROM (old_data->'order_receipt')
   AND (new_data->'person_received_by_operations') IS NOT DISTINCT FROM (old_data->'person_received_by_operations')
   AND (new_data->'operations_approval') IS NOT DISTINCT FROM (old_data->'operations_approval') THEN RETURN NEW; END IF;
 r:=erp_approvals_private.review_current_v1(OLD.order_number::text);
 IF r.action_key=action AND r.owner_member_id=OLD.team_member_id::text
   AND r.status IN ('approved','rejected') AND lower(btrim(coalesce(NEW.sv_approval::text,'')))=r.status
   AND lower(btrim(coalesce(NEW.status::text,'')))='in progress'
   AND coalesce(NEW.quantity_received_by_operations,0)=coalesce(OLD.quantity_received_by_operations,0)
   AND (new_data->'order_receipt') IS NOT DISTINCT FROM (old_data->'order_receipt')
   AND (new_data->'person_received_by_operations') IS NOT DISTINCT FROM (old_data->'person_received_by_operations')
   AND (new_data->'operations_approval') IS NOT DISTINCT FROM (old_data->'operations_approval') THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'Use Confirm in the Orders Review Sign & Approve workflow.' USING ERRCODE='23514';
END $$;

-- If amendments are installed, keep their separate current configuration
-- rather than treating the one person who signed a new ordinary order as
-- an immutable amendment approver. Accounts remains a mandatory next step.
DO $amend$
DECLARE def text; old_fragment text:='IF req.id IS NOT NULL THEN workflow:=req.workflow_snapshot; ELSE';
 new_fragment text:='IF req.id IS NOT NULL AND req.workflow_snapshot->>''policyRevision'' IS DISTINCT FROM ''direct-review-permission-v1'' THEN workflow:=req.workflow_snapshot; ELSE';
BEGIN
 IF to_regprocedure('public.erp_stage_order_amendment_v1(text,text[],text,jsonb)') IS NOT NULL THEN
   SELECT pg_get_functiondef(to_regprocedure('public.erp_stage_order_amendment_v1(text,text[],text,jsonb)')) INTO def;
   IF strpos(def,new_fragment)>0 THEN RETURN; END IF;
   IF strpos(def,old_fragment)=0 THEN RAISE EXCEPTION 'Amendment workflow differs from the reviewed version; no changes applied.'; END IF;
   EXECUTE replace(def,old_fragment,new_fragment);
 END IF;
END $amend$;

REVOKE ALL ON FUNCTION public.erp_orders_review_direct_sign_v1(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_orders_review_direct_sign_v1(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) TO service_role;
REVOKE ALL ON FUNCTION erp_approvals_private.review_insert_v1(),erp_approvals_private.required_review_write_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
