-- Phase 5: new Orders Review orders only. Run AFTER phases 1–3 SQL.
-- No historical backfill. A rule disabled at submission leaves the old flow intact.
BEGIN;
DO $$
BEGIN
 IF to_regclass('erp_approvals_private.settings_revisions') IS NULL OR
    to_regclass('public.team_member_sv_schools') IS NULL OR
    to_regclass('public.erp_member_feature_profiles') IS NULL OR
    to_regclass('public.erp_member_feature_grants') IS NULL OR
    to_regclass('public.orders') IS NULL THEN
   RAISE EXCEPTION 'Install Signature Foundation, Approval Engine, Approval Settings, Advanced Permissions and supervisor links first.';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION erp_approvals_private.review_action_v1(p_type text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE regexp_replace(lower(coalesce(p_type,'')),'[^a-z]','','g')
  WHEN 'requestproducts' THEN 'orders.review.request_products'
  WHEN 'withdrawproducts' THEN 'orders.review.withdraw_products'
  WHEN 'requestmaintenance' THEN 'orders.review.request_maintenance'
  ELSE NULL END
$$;
CREATE OR REPLACE FUNCTION erp_approvals_private.review_pending_v1(p_status text,p_approval text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT lower(btrim(coalesce(p_status,''))) IN ('under supervision','not started')
    AND lower(btrim(coalesce(p_approval,''))) IN ('','not started','pending')
$$;
CREATE OR REPLACE FUNCTION erp_approvals_private.review_archived_v1(p_status text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT lower(btrim(coalesce(p_status,''))) IN ('archive','archived')
$$;
-- Hash the actual approval material, NOT mutable fulfillment state, cached UI
-- data or user-supplied JSON. Source row IDs bind the approval to this order.
CREATE OR REPLACE FUNCTION erp_approvals_private.review_material_v1(p_row jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_object_agg(k,coalesce(p_row->k,'null'::jsonb)) FROM unnest(ARRAY[
   'id','product_id','product_name','product_url','unit_price','quantity_requested',
   'quantity_edited_by_supervisor','reason','issue_description','priority_level',
   'requested_delivery_date','product_tag','kit_tag','customize_id','serial_number',
   'source_kits'
 ]) k
$$;
CREATE OR REPLACE FUNCTION erp_approvals_private.review_source_v1(p_number text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH rows AS (
    SELECT o.*,erp_approvals_private.review_action_v1(o.order_type::text) AS action,
      erp_approvals_private.review_archived_v1(o.status::text) AS archived
    FROM public.orders o WHERE o.order_number::text=p_number
 ), counts AS (
    SELECT count(*) AS n,count(*) FILTER(WHERE NOT archived) AS active,
      count(DISTINCT team_member_id::text) AS owners,count(DISTINCT action) AS actions,
      min(team_member_id::text) AS owner,min(action) AS action,
      bool_and(team_member_id IS NOT NULL AND action IS NOT NULL
        AND coalesce(issue_description::text,'') !~* '^\s*created from proposal:') AS valid,
      bool_and(erp_approvals_private.review_pending_v1(status::text,sv_approval::text)
        AND coalesce(quantity_received_by_operations,0)=0
        AND NULLIF(to_jsonb(rows)->>'order_receipt','') IS NULL
        AND NULLIF(to_jsonb(rows)->>'person_received_by_operations','') IS NULL) FILTER(WHERE NOT archived) AS pending,
      bool_and(lower(btrim(coalesce(sv_approval::text,'')))='approved') FILTER(WHERE NOT archived) AS approved,
      bool_and(lower(btrim(coalesce(sv_approval::text,'')))='rejected') FILTER(WHERE NOT archived) AS rejected,
      bool_and(lower(btrim(coalesce(status::text,''))) IN ('in progress','under supervision','not started')
        AND coalesce(quantity_received_by_operations,0)=0
        AND NULLIF(to_jsonb(rows)->>'order_receipt','') IS NULL
        AND NULLIF(to_jsonb(rows)->>'person_received_by_operations','') IS NULL) FILTER(WHERE NOT archived) AS safe_to_reopen,
      jsonb_agg(erp_approvals_private.review_material_v1(to_jsonb(rows)) ORDER BY id::text) FILTER(WHERE NOT archived) AS items
    FROM rows
 )
 SELECT jsonb_build_object('valid',n BETWEEN 1 AND 500 AND coalesce(valid,false) AND owners=1 AND actions=1
       AND owner ~ '^[A-Za-z0-9_-]{1,128}$',
   'count',n,'active',active,'owner',owner,'action',action,'pending',coalesce(pending,false),
   'approved',coalesce(approved,false),'rejected',coalesce(rejected,false),'safeToReopen',coalesce(safe_to_reopen,false),
   'document',jsonb_build_object('orderNumber',p_number,'action',action,'items',coalesce(items,'[]'::jsonb)))
 FROM counts
$$;
-- Lock the one order number shared by all three action keys. The module RPC
-- additionally locks source writes before reading or deciding. Conflicting
-- concurrent edits may retry; a stale revision can never be accepted.
CREATE OR REPLACE FUNCTION erp_approvals_private.review_lock_v1(p_number text)
RETURNS void LANGUAGE sql SET search_path=pg_catalog AS $$
 SELECT pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0))
$$;
CREATE OR REPLACE FUNCTION erp_approvals_private.review_current_v1(p_number text)
RETURNS erp_approvals_private.requests LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT r FROM erp_approvals_private.requests r
 WHERE r.subject_key='order:'||p_number AND r.superseded_at IS NULL
   AND r.action_key IN ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
 ORDER BY r.id DESC LIMIT 1
$$;
-- Current rules are consulted only for a genuinely new, pending order; all
-- later cycles retain its original policy so turning the rule off cannot
-- silently bypass a previously required signature.
CREATE OR REPLACE FUNCTION erp_approvals_private.review_sync_v1(p_number text,p_new boolean,p_old_progress boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 s jsonb; r erp_approvals_private.requests%ROWTYPE; policy jsonb; result jsonb; owner_name text;
BEGIN
 IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$',false) THEN RETURN; END IF;
 PERFORM erp_approvals_private.review_lock_v1(p_number);
 r:=erp_approvals_private.review_current_v1(p_number);
 IF r.id IS NULL AND NOT p_new THEN RETURN; END IF;
 IF r.id IS NOT NULL AND p_new THEN RAISE EXCEPTION 'This order number is reserved by an earlier approval. Use a new order number.'; END IF;
 s:=erp_approvals_private.review_source_v1(p_number);
 IF r.id IS NULL THEN
   IF NOT p_new OR s->>'action' IS NULL OR (s->>'active')::int=0 OR (s->>'pending')::boolean IS NOT TRUE THEN RETURN; END IF;
   policy:=erp_approvals_private.settings_current_v1(s->>'action');
   IF (policy->>'requireSignature')::boolean IS NOT TRUE THEN RETURN; END IF;
   IF (s->>'valid')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'Signature approval requires a valid single-owner order.'; END IF;
   SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160) INTO owner_name
    FROM public.team_members m WHERE m.id::text=s->>'owner';
   IF owner_name IS NULL THEN RAISE EXCEPTION 'Signature approval requires a known order owner.'; END IF;
   result:=public.erp_approval_start_v1(s->>'action','order:'||p_number,s->>'owner',s->>'owner',owner_name,
     s->'document',jsonb_build_object('mode',policy->>'mode','approvers',policy->'approvers','policyRevision',policy->>'revision'),NULL,'submit');
   IF result->>'ok'<>'true' THEN RAISE EXCEPTION 'Unable to create required signature approval (%).',result->>'code'; END IF;
   RETURN;
 END IF;
 -- Entirely archived or undone orders cannot be decided, but retain history.
 IF (s->>'count')::int=0 OR (s->>'active')::int=0 THEN RETURN; END IF;
 IF (s->>'valid')::boolean IS NOT TRUE OR s->>'action'<>r.action_key OR s->>'owner'<>r.owner_member_id THEN
   RAISE EXCEPTION 'A signed approval order cannot change owner or order type.';
 END IF;
 IF r.status='rejected' AND s->'document'<>r.document_snapshot THEN
   RAISE EXCEPTION 'A rejected signature approval is final. Submit a new order.';
 END IF;
 IF s->'document'<>r.document_snapshot AND r.status IN ('pending','approved') THEN
   IF r.status='approved' AND (p_old_progress OR (s->>'safeToReopen')::boolean IS NOT TRUE) THEN
     RAISE EXCEPTION 'The approved order has fulfillment activity. Material edits require a new order.';
   END IF;
   IF r.status='pending' AND (s->>'pending')::boolean IS NOT TRUE THEN
     RAISE EXCEPTION 'Complete Sign & Approve before progressing this order.';
   END IF;
   result:=public.erp_approval_start_v1(r.action_key,r.subject_key,r.owner_member_id,'system-order-review',
     'System (order changed)',s->'document',r.workflow_snapshot,r.id::text,'reconcile');
   IF result->>'ok'<>'true' THEN RAISE EXCEPTION 'Unable to renew signature approval (%).',result->>'code'; END IF;
   -- Source and approval cycle are reset in the same transaction. The nested
   -- UPDATE trigger sees the new exact revision and merely validates status.
   IF r.status='approved' THEN
     UPDATE public.orders SET sv_approval=NULL,status='Under Supervision',rejected_reason=NULL
      WHERE order_number::text=p_number AND NOT erp_approvals_private.review_archived_v1(status::text);
   END IF;
   RETURN;
 END IF;
 IF (r.status IN ('pending','returned') AND (s->>'pending')::boolean IS NOT TRUE)
    OR (r.status='approved' AND (s->>'approved')::boolean IS NOT TRUE)
    OR (r.status='rejected' AND (s->>'rejected')::boolean IS NOT TRUE) THEN
    RAISE EXCEPTION 'This order requires the Sign & Approve workflow. Direct approval changes are disabled.';
 END IF;
END $$;

-- Prevent moving an enrolled component to another identity and protect
-- historical signed/rejected documents from destructive deletion.
CREATE OR REPLACE FUNCTION erp_approvals_private.review_identity_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_approvals_private.requests%ROWTYPE;
BEGIN
 r:=erp_approvals_private.review_current_v1(OLD.order_number::text);
 IF TG_OP='UPDATE' AND NEW.order_number IS DISTINCT FROM OLD.order_number
   AND (erp_approvals_private.review_current_v1(NEW.order_number::text)).id IS NOT NULL THEN
   RAISE EXCEPTION 'Cannot move an existing row into a signature approval order.';
 END IF;
 IF r.id IS NOT NULL THEN
   IF TG_OP='DELETE' THEN
     IF r.status IN ('approved','rejected') OR EXISTS(SELECT 1 FROM erp_approvals_private.decisions d WHERE d.request_id=r.id AND d.decision='approve') THEN RAISE EXCEPTION 'Use Archive for signed or rejected orders.'; END IF;
     RETURN OLD;
   END IF;
   IF NEW.order_number IS DISTINCT FROM OLD.order_number OR NEW.order_type IS DISTINCT FROM OLD.order_type
     OR NEW.team_member_id IS DISTINCT FROM OLD.team_member_id THEN
     RAISE EXCEPTION 'A signature approval order cannot change its source identity.';
   END IF;
   IF r.status IN ('pending','returned') AND
     (coalesce(NEW.quantity_received_by_operations,0)<>0 OR
      (to_jsonb(NEW)->'order_receipt') IS DISTINCT FROM (to_jsonb(OLD)->'order_receipt') OR
      (to_jsonb(NEW)->'person_received_by_operations') IS DISTINCT FROM (to_jsonb(OLD)->'person_received_by_operations')) THEN
     RAISE EXCEPTION 'Complete Sign & Approve before recording fulfillment.';
   END IF;
   IF r.status='approved' AND erp_approvals_private.review_material_v1(to_jsonb(NEW)) IS DISTINCT FROM erp_approvals_private.review_material_v1(to_jsonb(OLD))
      AND (lower(btrim(coalesce(OLD.status::text,''))) NOT IN ('in progress','under supervision','not started')
        OR coalesce(OLD.quantity_received_by_operations,0)<>0
        OR NULLIF(to_jsonb(OLD)->>'order_receipt','') IS NOT NULL
        OR NULLIF(to_jsonb(OLD)->>'person_received_by_operations','') IS NOT NULL) THEN
     RAISE EXCEPTION 'The approved order has fulfillment activity or is archived. Material edits require a new order.';
   END IF;
   -- No direct change of an auditable rejection reason.
   IF r.status IN ('approved','rejected') AND NEW.rejected_reason IS DISTINCT FROM OLD.rejected_reason THEN
     IF r.status='approved' AND NEW.rejected_reason IS NOT NULL THEN RAISE EXCEPTION 'Approval reason is locked.'; END IF;
     IF r.status='rejected' AND NOT EXISTS(SELECT 1 FROM erp_approvals_private.decisions d
        WHERE d.request_id=r.id AND d.decision='reject' AND d.reason=NEW.rejected_reason) THEN
        RAISE EXCEPTION 'Rejection reason is locked.';
     END IF;
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION erp_approvals_private.review_insert_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n text; is_new boolean;
BEGIN
 FOR n IN SELECT DISTINCT x.order_number::text FROM review_inserted x WHERE x.order_number IS NOT NULL ORDER BY 1 LOOP
   SELECT NOT EXISTS(SELECT 1 FROM public.orders o WHERE o.order_number::text=n
     AND NOT EXISTS(SELECT 1 FROM review_inserted i WHERE i.id=o.id)) INTO is_new;
   PERFORM erp_approvals_private.review_sync_v1(n,is_new,false);
 END LOOP;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION erp_approvals_private.review_update_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n text; progressed boolean;
BEGIN
 FOR n IN SELECT x.order_number::text FROM review_before x WHERE x.order_number IS NOT NULL
   UNION SELECT x.order_number::text FROM review_after x WHERE x.order_number IS NOT NULL ORDER BY 1 LOOP
   SELECT coalesce(bool_or(NOT erp_approvals_private.review_archived_v1(x.status::text) AND
      (lower(btrim(coalesce(x.status::text,''))) NOT IN ('in progress','under supervision','not started')
      OR coalesce(x.quantity_received_by_operations,0)<>0
      OR NULLIF(to_jsonb(x)->>'order_receipt','') IS NOT NULL
      OR NULLIF(to_jsonb(x)->>'person_received_by_operations','') IS NOT NULL)),false)
    INTO progressed FROM review_before x WHERE x.order_number::text=n;
   PERFORM erp_approvals_private.review_sync_v1(n,false,progressed);
 END LOOP;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION erp_approvals_private.review_delete_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n text;
BEGIN
 FOR n IN SELECT DISTINCT x.order_number::text FROM review_deleted x WHERE x.order_number IS NOT NULL ORDER BY 1 LOOP
   PERFORM erp_approvals_private.review_sync_v1(n,false,false);
 END LOOP;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS erp_review_sign_identity_v1 ON public.orders;
CREATE TRIGGER erp_review_sign_identity_v1 BEFORE UPDATE OR DELETE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION erp_approvals_private.review_identity_guard_v1();
DROP TRIGGER IF EXISTS erp_review_sign_insert_v1 ON public.orders;
CREATE TRIGGER erp_review_sign_insert_v1 AFTER INSERT ON public.orders REFERENCING NEW TABLE AS review_inserted
 FOR EACH STATEMENT EXECUTE FUNCTION erp_approvals_private.review_insert_v1();
DROP TRIGGER IF EXISTS erp_review_sign_update_v1 ON public.orders;
CREATE TRIGGER erp_review_sign_update_v1 AFTER UPDATE ON public.orders REFERENCING OLD TABLE AS review_before NEW TABLE AS review_after
 FOR EACH STATEMENT EXECUTE FUNCTION erp_approvals_private.review_update_v1();
DROP TRIGGER IF EXISTS erp_review_sign_delete_v1 ON public.orders;
CREATE TRIGGER erp_review_sign_delete_v1 AFTER DELETE ON public.orders REFERENCING OLD TABLE AS review_deleted
 FOR EACH STATEMENT EXECUTE FUNCTION erp_approvals_private.review_delete_v1();

-- Re-evaluate active identity and explicit Advanced Permissions at decision
-- time. A saved assignment alone cannot confer a new scope or page access.
CREATE OR REPLACE FUNCTION erp_approvals_private.review_grants_v1(p_actor text,p_keys text[])
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE enabled boolean;
BEGIN
 SELECT p.enabled INTO enabled FROM public.erp_member_feature_profiles p WHERE p.team_member_id=p_actor FOR SHARE;
 RETURN enabled IS TRUE AND EXISTS(SELECT 1 FROM public.team_members m WHERE m.id::text=p_actor
     AND coalesce(to_jsonb(m)->>'is_active','true')<>'false')
   AND NOT EXISTS(SELECT 1 FROM unnest(p_keys) k WHERE NOT EXISTS(
     SELECT 1 FROM public.erp_member_feature_grants g WHERE g.team_member_id=p_actor AND g.permission_key=k
      AND g.is_allowed IS TRUE AND g.data_scope='all'));
END $$;

-- Only this trusted service-role adapter accepts decisions. Identity comes
-- from the authenticated server session. Document and signature version are
-- resolved under the engine/source locks, never accepted as client data.
CREATE OR REPLACE FUNCTION public.erp_orders_review_sign_v1(
 p_number text,p_action text,p_actor text,p_actor_name text,p_operation text,
 p_request text DEFAULT NULL,p_revision text DEFAULT NULL,p_signature text DEFAULT NULL,
 p_decision text DEFAULT NULL,p_reason text DEFAULT NULL,p_confirmed boolean DEFAULT false,
 p_allow_review boolean DEFAULT false,p_allow_own boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 s jsonb;r erp_approvals_private.requests%ROWTYPE;result jsonb;d jsonb;
 own_view boolean; review_view boolean; can_act boolean; can_resubmit boolean; latest_signature text;
BEGIN
 IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$' AND p_action IN
  ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
  AND p_operation IN ('read','decide','resubmit'),false)
  OR NOT erp_approvals_private.valid_actor_v1(p_actor,p_actor_name) THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 -- Do not serialize read-only calls; writes exclude concurrent source edits.
 IF p_operation<>'read' THEN
   LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
   PERFORM erp_approvals_private.review_lock_v1(p_number);
 END IF;
 r:=erp_approvals_private.review_current_v1(p_number);
 IF r.id IS NULL THEN
   IF p_operation='read' THEN RETURN jsonb_build_object('ok',true,'legacy',true); END IF;
   RETURN erp_approvals_private.error_v1('not_found');
 END IF;
 s:=erp_approvals_private.review_source_v1(p_number);
 IF (s->>'valid')::boolean IS NOT TRUE OR s->>'action'<>p_action THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 own_view:=p_allow_own IS TRUE AND p_actor=s->>'owner' AND erp_approvals_private.review_grants_v1(p_actor,ARRAY['orders.my.view','orders.my.view_details']);
 review_view:=p_allow_review IS TRUE AND erp_approvals_private.review_grants_v1(p_actor,ARRAY['orders.review.view','orders.review.view_details'])
  AND EXISTS(SELECT 1 FROM public.team_member_sv_schools j WHERE j.team_member_id::text=p_actor AND j.visible_team_member_id::text=s->>'owner');
 IF NOT (own_view OR review_view) THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 IF r.action_key<>p_action OR r.owner_member_id<>s->>'owner' THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 can_act:=review_view AND erp_approvals_private.review_grants_v1(p_actor,ARRAY['orders.review.approve','orders.review.bulk_approve'])
   AND erp_approvals_private.can_decide_v1(r.id,p_actor) AND (s->>'pending')::boolean
   AND (s->>'active')::int>0 AND r.status='pending' AND s->'document'=r.document_snapshot;
 can_resubmit:=own_view AND erp_approvals_private.review_grants_v1(p_actor,ARRAY['orders.my.edit'])
   AND r.status='returned' AND (s->>'pending')::boolean AND (s->>'active')::int>0;
 IF p_operation='decide' THEN
   IF NOT can_act THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
   result:=public.erp_approval_decide_v1(p_request,p_action,r.subject_key,p_actor,p_actor_name,p_decision,p_reason,
    p_confirmed,p_revision,p_signature,r.owner_member_id,s->'document');
   IF result->>'ok'<>'true' THEN RETURN result; END IF;
   IF result#>>'{request,status}' IN ('approved','rejected') THEN
     UPDATE public.orders SET sv_approval=CASE WHEN result#>>'{request,status}'='approved' THEN 'Approved' ELSE 'Rejected' END,
        rejected_reason=CASE WHEN result#>>'{request,status}'='rejected' THEN btrim(p_reason) ELSE NULL END,status='In progress'
       WHERE order_number::text=p_number AND NOT erp_approvals_private.review_archived_v1(status::text);
   END IF;
   RETURN jsonb_build_object('ok',true,'status',result#>>'{request,status}');
 ELSIF p_operation='resubmit' THEN
   IF NOT can_resubmit OR p_confirmed IS DISTINCT FROM true OR p_request IS DISTINCT FROM r.id::text
    OR p_revision IS DISTINCT FROM erp_approvals_private.revision_v1(r.owner_member_id,s->'document') THEN
     RETURN erp_approvals_private.error_v1('forbidden_or_stale');
   END IF;
   result:=public.erp_approval_start_v1(r.action_key,r.subject_key,r.owner_member_id,p_actor,p_actor_name,s->'document',
      r.workflow_snapshot,r.id::text,'submit');
   IF result->>'ok'<>'true' THEN RETURN result; END IF;
   RETURN jsonb_build_object('ok',true,'status','pending');
 END IF;
 -- Source reviewers who are not assigned still see that old buttons are
 -- disabled, but do not get someone else's approval metadata or signatures.
 IF p_actor<>r.owner_member_id AND NOT EXISTS(SELECT 1 FROM erp_approvals_private.assignments WHERE request_id=r.id AND member_id=p_actor) THEN
   RETURN jsonb_build_object('ok',true,'legacy',false,'restricted',true);
 END IF;
 -- A selected historical center cycle must never silently target a new one.
 IF p_request IS NOT NULL AND p_request<>r.id::text THEN
   RETURN jsonb_build_object('ok',true,'legacy',false,'historical',true);
 END IF;
 result:=public.erp_approval_get_v1(r.id::text,r.action_key,r.subject_key,p_actor,false,false,r.owner_member_id,s->'document');
 IF result->>'ok'<>'true' THEN RETURN result; END IF;
 d:=result->'request';
 IF can_act THEN SELECT v.id::text INTO latest_signature FROM erp_signatures_private.versions v WHERE v.member_id=p_actor ORDER BY v.id DESC LIMIT 1; END IF;
 RETURN jsonb_build_object('ok',true,'legacy',false,'request',d-ARRAY['events','decisions','assignments','ownerMemberId','createdByMemberId']
   ||jsonb_build_object('assignments',coalesce((SELECT jsonb_agg(x-'memberId') FROM jsonb_array_elements(d->'assignments') as a(x)),'[]'::jsonb),
     'decisions',coalesce((SELECT jsonb_agg(x-ARRAY['actorMemberId','signatureDigest','signatureVersion','documentRevision']) FROM jsonb_array_elements(d->'decisions') as a(x)),'[]'::jsonb)),
   'canAct',can_act,'canResubmit',can_resubmit,'signatureVersion',latest_signature,
   'currentRevision',erp_approvals_private.revision_v1(r.owner_member_id,s->'document'),
   'document',s->'document');
END $$;
-- Preserve the monotonically increasing number even if Undo deletes the
-- last order. Both Next.js creation paths share this very short reservation
-- transaction; skipped numbers after a rejected cart are intentional.
CREATE TABLE IF NOT EXISTS erp_approvals_private.review_order_number_v1 (
 slot boolean PRIMARY KEY DEFAULT true CHECK(slot), last_number bigint NOT NULL CHECK(last_number>=0)
);
INSERT INTO erp_approvals_private.review_order_number_v1(slot,last_number) VALUES(true,0) ON CONFLICT DO NOTHING;
ALTER TABLE erp_approvals_private.review_order_number_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON erp_approvals_private.review_order_number_v1 FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.erp_reserve_order_number_v1()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n bigint; source_max bigint; history_max bigint;
BEGIN
 SELECT last_number INTO n FROM erp_approvals_private.review_order_number_v1 WHERE slot FOR UPDATE;
 SELECT max(CASE WHEN o.order_number::text ~ '^[0-9]{1,10}$' THEN o.order_number::text::bigint END) INTO source_max FROM public.orders o;
 SELECT max(substring(r.subject_key FROM 7)::bigint) INTO history_max FROM erp_approvals_private.requests r
 WHERE r.action_key IN ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
 AND r.subject_key ~ '^order:[1-9][0-9]{0,9}$';
 n:=greatest(n,coalesce(source_max,0),coalesce(history_max,0))+1;
 IF n>9999999999 THEN RAISE EXCEPTION 'Order number limit reached.'; END IF;
 UPDATE erp_approvals_private.review_order_number_v1 SET last_number=n WHERE slot;
 RETURN jsonb_build_object('ok',true,'number',n::text);
END $$;
REVOKE ALL ON FUNCTION public.erp_reserve_order_number_v1() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_reserve_order_number_v1() TO service_role;
REVOKE ALL ON FUNCTION
 erp_approvals_private.review_action_v1(text),erp_approvals_private.review_pending_v1(text,text),
 erp_approvals_private.review_archived_v1(text),erp_approvals_private.review_material_v1(jsonb),
 erp_approvals_private.review_source_v1(text),erp_approvals_private.review_lock_v1(text),
 erp_approvals_private.review_current_v1(text),erp_approvals_private.review_sync_v1(text,boolean,boolean),
 erp_approvals_private.review_identity_guard_v1(),erp_approvals_private.review_insert_v1(),
 erp_approvals_private.review_update_v1(),erp_approvals_private.review_delete_v1(),
 erp_approvals_private.review_grants_v1(text,text[])
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_orders_review_sign_v1(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_orders_review_sign_v1(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
