-- Require an explicit signed final review for pending Withdrawal and Maintenance
-- orders. Preserve historic approvals and configured approvers. No backfill.
BEGIN;
DO $$ BEGIN
 IF to_regprocedure('public.erp_orders_review_sign_v1(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean)') IS NULL
    OR to_regprocedure('public.erp_order_revision_access_v1(text,text[])') IS NULL THEN
   RAISE EXCEPTION 'Install Orders Review Sign & Approve and the 2026-12-03 revision migration first.';
 END IF;
END $$;

-- Operational technical-visit notes do not change the original signed issue.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS maintenance_visit_issue text;

CREATE OR REPLACE FUNCTION public.erp_orders_review_required_sign_v1(
 p_number text,p_action text,p_actor text,p_actor_name text,p_operation text,
 p_request text DEFAULT NULL,p_revision text DEFAULT NULL,p_signature text DEFAULT NULL,
 p_decision text DEFAULT NULL,p_reason text DEFAULT NULL,p_confirmed boolean DEFAULT false,
 p_allow_review boolean DEFAULT false,p_allow_own boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 s jsonb; r erp_approvals_private.requests%ROWTYPE; policy jsonb; workflow jsonb;
 approvers jsonb; preview_revision text; owner_name text; latest_signature text;
 result jsonb; pending_id text; first_eligible boolean;
BEGIN
 IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$' AND p_action IN
    ('orders.review.withdraw_products','orders.review.request_maintenance')
    AND p_operation IN ('read','decide','resubmit'),false)
    OR NOT erp_approvals_private.valid_actor_v1(p_actor,p_actor_name)
 THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 -- Do not enroll on GET or before the first explicit confirmed decision.
 IF p_operation='decide' THEN
   LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
   PERFORM erp_approvals_private.review_lock_v1(p_number);
 END IF;
 r:=erp_approvals_private.review_current_v1(p_number);
 IF r.id IS NOT NULL OR p_operation='resubmit' OR p_request IS NOT NULL THEN
   RETURN public.erp_orders_review_sign_v1(p_number,p_action,p_actor,p_actor_name,p_operation,
      p_request,p_revision,p_signature,p_decision,p_reason,p_confirmed,p_allow_review,p_allow_own);
 END IF;
 s:=erp_approvals_private.review_source_v1(p_number);
 IF (s->>'valid')::boolean IS NOT TRUE OR s->>'action' IS DISTINCT FROM p_action
    OR (s->>'pending')::boolean IS NOT TRUE OR (s->>'active')::int<1 THEN
   IF p_operation='read' THEN RETURN jsonb_build_object('ok',true,'legacy',false,'historical',true); END IF;
   RETURN erp_approvals_private.error_v1('not_found');
 END IF;
 IF p_allow_review IS NOT TRUE OR NOT erp_approvals_private.review_grants_v1(p_actor,
    ARRAY['orders.review.view','orders.review.view_details','orders.review.approve','orders.review.bulk_approve'])
    OR NOT EXISTS(SELECT 1 FROM public.team_member_sv_schools j WHERE j.team_member_id::text=p_actor
        AND j.visible_team_member_id::text=s->>'owner') THEN
   IF p_operation='read' THEN RETURN jsonb_build_object('ok',true,'legacy',false,'restricted',true); END IF;
   RETURN erp_approvals_private.error_v1('not_found');
 END IF;
 IF p_operation='decide' THEN
   PERFORM 1 FROM public.team_member_sv_schools j WHERE j.team_member_id::text=p_actor
        AND j.visible_team_member_id::text=s->>'owner' FOR SHARE;
   IF NOT FOUND THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 END IF;
 policy:=erp_approvals_private.settings_current_v1(p_action);
 IF policy->>'ok' IS DISTINCT FROM 'true' THEN RETURN erp_approvals_private.error_v1('invalid_workflow'); END IF;
 IF jsonb_array_length(policy->'approvers')>0 THEN
   approvers:=policy->'approvers';
   workflow:=jsonb_build_object('mode',policy->>'mode','approvers',approvers,'policyRevision',policy->>'revision');
 ELSE
   -- No saved roster: any existing authorized supervisor for this owner.
   -- Deterministic snapshot carries the same right to review after return.
   SELECT coalesce(jsonb_agg(jsonb_build_object('memberId',member_id,'label',label) ORDER BY member_id),'[]'::jsonb)
   INTO approvers FROM (
     SELECT m.id::text AS member_id,left(coalesce(nullif(btrim(m.name::text),''),'Supervisor'),120) AS label
     FROM public.team_members m
     JOIN public.erp_member_feature_profiles p ON p.team_member_id=m.id::text AND p.enabled
     WHERE m.id::text ~ '^[A-Za-z0-9_-]{1,128}$'
       AND coalesce(to_jsonb(m)->>'is_active','true')<>'false'
       AND EXISTS(SELECT 1 FROM public.team_member_sv_schools j WHERE j.team_member_id::text=m.id::text
         AND j.visible_team_member_id::text=s->>'owner')
       AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['orders.review.view','orders.review.view_details',
         'orders.review.approve','orders.review.bulk_approve']) k WHERE NOT EXISTS(
           SELECT 1 FROM public.erp_member_feature_grants g WHERE g.team_member_id=m.id::text
             AND g.permission_key=k AND g.is_allowed AND g.data_scope='all'))
     ORDER BY m.id::text LIMIT 31
   ) roster;
   IF jsonb_array_length(approvers) NOT BETWEEN 1 AND 30 THEN
     RETURN erp_approvals_private.error_v1('required_review_roster');
   END IF;
   workflow:=jsonb_build_object('mode','single','approvers',approvers,'policyRevision','supervisor-roster-v1');
 END IF;
 first_eligible:=EXISTS(SELECT 1 FROM jsonb_array_elements(approvers) WITH ORDINALITY x(a,n)
   WHERE a->>'memberId'=p_actor AND (workflow->>'mode'<>'sequential' OR n=1));
 IF NOT first_eligible THEN
   IF p_operation='read' THEN RETURN jsonb_build_object('ok',true,'legacy',false,'restricted',true); END IF;
   RETURN erp_approvals_private.error_v1('forbidden_or_stale');
 END IF;
 -- Preview binds exact source rows, current roster/policy and the authenticated reviewer.
 preview_revision:=erp_approvals_private.revision_v1(s->>'owner',jsonb_build_object(
   'document',s->'document','workflow',workflow,'reviewer',p_actor,'order',p_number,'action',p_action));
 IF p_operation='read' THEN
   SELECT v.id::text INTO latest_signature FROM erp_signatures_private.versions v WHERE v.member_id=p_actor ORDER BY v.id DESC LIMIT 1;
   RETURN jsonb_build_object('ok',true,'legacy',false,'canAct',true,'canResubmit',false,
     'signatureVersion',latest_signature,'currentRevision',preview_revision,
     'request',jsonb_build_object('id',NULL,'status','pending','documentRevision',preview_revision,
       'approvedCount',0,'requiredCount',CASE WHEN workflow->>'mode'='single' THEN 1 ELSE jsonb_array_length(approvers) END,
       'decisions','[]'::jsonb));
 END IF;

 IF p_confirmed IS DISTINCT FROM true THEN RETURN erp_approvals_private.error_v1('confirmation_required'); END IF;
 IF p_revision IS DISTINCT FROM preview_revision THEN RETURN erp_approvals_private.error_v1('revision_changed'); END IF;
 IF NOT coalesce(p_decision IN ('approve','return','reject'),false)
   OR (p_decision='approve' AND p_reason IS NOT NULL)
   OR (p_decision<>'approve' AND p_signature IS NOT NULL)
 THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160) INTO owner_name
   FROM public.team_members m WHERE m.id::text=s->>'owner';
 IF owner_name IS NULL THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 BEGIN
   result:=public.erp_approval_start_v1(p_action,'order:'||p_number,s->>'owner',s->>'owner',owner_name,
       s->'document',workflow,NULL,'submit');
   IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE SQLSTATE 'PBR01'; END IF;
   pending_id:=result#>>'{request,id}';
   result:=public.erp_orders_review_sign_v1(p_number,p_action,p_actor,p_actor_name,'decide',
     pending_id,result#>>'{request,documentRevision}',p_signature,p_decision,p_reason,p_confirmed,p_allow_review,p_allow_own);
   IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE SQLSTATE 'PBR01'; END IF;
   RETURN result;
 EXCEPTION WHEN SQLSTATE 'PBR01' THEN
   -- A failed confirmation rolls back enrollment and its outbox events.
   RETURN result;
 END;
END $$;

-- Prevent the previous bulk/row approval and fulfillment endpoints (including
-- stale client builds) from writing past review. The canonical engine changes
-- the request state BEFORE it writes the matching approval to public.orders.
CREATE OR REPLACE FUNCTION erp_approvals_private.required_review_write_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_approvals_private.requests%ROWTYPE; action text; old_data jsonb; new_data jsonb;
BEGIN
 action:=erp_approvals_private.review_action_v1(OLD.order_type::text);
 IF action IS NULL OR action NOT IN ('orders.review.withdraw_products','orders.review.request_maintenance')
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
DROP TRIGGER IF EXISTS erp_required_review_write_guard_v1 ON public.orders;
CREATE TRIGGER erp_required_review_write_guard_v1 BEFORE UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION erp_approvals_private.required_review_write_guard_v1();

REVOKE ALL ON FUNCTION erp_approvals_private.required_review_write_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_orders_review_required_sign_v1(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_orders_review_required_sign_v1(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
