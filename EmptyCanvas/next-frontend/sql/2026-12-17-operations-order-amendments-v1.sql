-- A received Request Products order keeps its public order number. Proposed
-- quantities and additional products are signed as a delta, never as a receipt.
BEGIN;
CREATE SCHEMA IF NOT EXISTS erp_order_amend_private;
REVOKE ALL ON SCHEMA erp_order_amend_private FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE IF NOT EXISTS erp_order_amend_private.amendments (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_number text NOT NULL,
 owner_id text NOT NULL, author_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL DEFAULT 'review' CHECK(status IN ('review','accounts','applied','rejected')),
 baseline text NOT NULL, document jsonb NOT NULL, review_id bigint REFERENCES erp_approvals_private.requests(id),
 accounts_by text, accounts_at timestamptz, accounts_signature bigint REFERENCES erp_signatures_private.versions(id),
 approved_source jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS erp_active_order_amendment_v1 ON erp_order_amend_private.amendments(order_number)
 WHERE status IN ('review','accounts');
CREATE TABLE IF NOT EXISTS erp_order_amend_private.apply_context (
 order_number text PRIMARY KEY, transaction_id bigint NOT NULL
);
ALTER TABLE erp_order_amend_private.amendments ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_order_amend_private.apply_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA erp_order_amend_private FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION erp_order_amend_private.snapshot(n text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
 SELECT md5(jsonb_build_array(erp_order_handoff_private.source(n)->'document',
   (SELECT coalesce(jsonb_agg(jsonb_build_array(o.id,o.status,o.quantity_received_by_operations) ORDER BY o.id),'[]'::jsonb)
    FROM public.orders o WHERE o.order_number::text=n),
   (SELECT jsonb_build_array(h.document,h.prepared,h.accounts_at,h.warehouse_at,h.collected_at) FROM erp_order_handoff_private.handoffs h WHERE h.order_number=n))::text)
$f$;

CREATE OR REPLACE FUNCTION erp_order_amend_private.actor_name(a text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
 SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160)
 FROM public.team_members m WHERE m.id::text=a AND coalesce(to_jsonb(m)->>'is_active','true')<>'false'
$f$;

CREATE OR REPLACE FUNCTION erp_order_amend_private.in_apply(n text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
 SELECT EXISTS(SELECT 1 FROM erp_order_amend_private.apply_context c WHERE c.order_number=n AND c.transaction_id=txid_current())
$f$;

CREATE OR REPLACE FUNCTION erp_order_amend_private.visible(a text,m text,n text,o text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE v jsonb;
BEGIN
 IF m NOT IN ('review','accounts') OR erp_order_amend_private.actor_name(a) IS NULL THEN RETURN false; END IF;
 IF m='review' THEN RETURN EXISTS(SELECT 1 FROM public.team_member_sv_schools x
   WHERE x.team_member_id::text=a AND x.visible_team_member_id::text=o); END IF;
 IF m='accounts' AND NOT erp_order_handoff_private.page_access(a,'accounts',false) THEN RETURN false; END IF;
 v:=public.erp_order_page_visible_records_v1(a,'orders.'||m,ARRAY[n],ARRAY[]::text[]);
 RETURN v->>'restricted'='false' OR (v->>'restricted'='true' AND coalesce(v->'numbers' ? n,false));
END $f$;

-- Preserve the deployed approval/identity guards verbatim except for a
-- transaction-scoped branch. A stored approved amendment authorizes only its
-- approved material revision, never an unrelated edit.
CREATE OR REPLACE FUNCTION erp_approvals_private.review_identity_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_approvals_private.requests%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' AND NEW.order_number IS NOT DISTINCT FROM OLD.order_number
   AND NEW.order_type IS NOT DISTINCT FROM OLD.order_type AND NEW.team_member_id IS NOT DISTINCT FROM OLD.team_member_id
   AND to_jsonb(NEW)->'quantity_received_by_operations' IS NOT DISTINCT FROM to_jsonb(OLD)->'quantity_received_by_operations'
   AND to_jsonb(NEW)->'order_receipt' IS NOT DISTINCT FROM to_jsonb(OLD)->'order_receipt'
   AND NEW.status IS NOT DISTINCT FROM OLD.status
   AND erp_order_amend_private.in_apply(OLD.order_number::text) THEN RETURN NEW; END IF;
 r:=erp_approvals_private.review_current_v1(OLD.order_number::text);
 IF TG_OP='UPDATE' AND NEW.order_number IS DISTINCT FROM OLD.order_number
   AND (erp_approvals_private.review_current_v1(NEW.order_number::text)).id IS NOT NULL THEN
   RAISE EXCEPTION 'Cannot move an existing row into a signature approval order.';
 END IF;
 IF r.id IS NOT NULL THEN
   IF TG_OP='DELETE' THEN
     IF (r.status IN ('approved','rejected') OR EXISTS(
       SELECT 1 FROM erp_approvals_private.decisions d WHERE d.request_id=r.id AND d.decision='approve'))
       AND NOT EXISTS (
         SELECT 1 FROM erp_approvals_private.order_delete_context_v1 x
         WHERE x.transaction_id=txid_current() AND x.order_number=OLD.order_number::text
           AND OLD.id::text=ANY(x.component_ids)
       ) THEN RAISE EXCEPTION 'Use the authorized Delete action for signed or rejected orders.'; END IF;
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
 IF erp_order_amend_private.in_apply(p_number) THEN RETURN; END IF;
 s:=erp_approvals_private.review_source_v1(p_number);
 IF r.status='approved' AND (s->>'valid')::boolean AND (s->>'approved')::boolean
   AND (SELECT a.approved_source FROM erp_order_amend_private.amendments a
     WHERE a.order_number=p_number AND a.status='applied' ORDER BY a.id DESC LIMIT 1)=s->'document'
 THEN RETURN; END IF;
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

CREATE OR REPLACE FUNCTION public.erp_stage_order_amendment_v1(p_number text,p_ids text[],p_actor text,p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; a erp_order_amend_private.amendments;
 req erp_approvals_private.requests; workflow jsonb; cfg jsonb; result jsonb;
 line jsonb; normalized jsonb:='[]'; o public.orders; actor_name text; ids text[];
 rowid text; q numeric; previous numeric; received numeric; prepared numeric; scope text;
BEGIN
 IF NOT coalesce(p_number~'^[1-9][0-9]{0,9}$' AND cardinality(p_ids) BETWEEN 1 AND 500,false)
 OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100
 OR length(p_lines::text)>90000 THEN RAISE EXCEPTION 'Invalid amendment.' USING ERRCODE='22023'; END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM erp_approvals_private.review_lock_v1(p_number);
 SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160),g.data_scope INTO actor_name,scope
 FROM public.team_members m JOIN public.erp_member_feature_profiles p ON p.team_member_id=m.id::text
 JOIN public.erp_member_feature_grants g ON g.team_member_id=m.id::text
 WHERE m.id::text=p_actor AND coalesce(to_jsonb(m)->>'is_active','true')<>'false'
 AND p.enabled AND g.permission_key='orders.operations.edit' AND g.is_allowed FOR SHARE OF m,p,g;
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Edit Operations Orders access is required.' USING ERRCODE='42501'; END IF;
 SELECT array_agg(src.id::text) INTO ids FROM public.orders src WHERE src.order_number::text=p_number;
 IF NOT coalesce(ids @> p_ids AND p_ids @> ids AND cardinality(ids)=cardinality(p_ids),false)
 THEN RAISE EXCEPTION 'Reopen the full order before editing.' USING ERRCODE='23514'; END IF;
 s:=erp_order_handoff_private.source(p_number);
 IF (scope='own' AND s->>'ownerId' IS DISTINCT FROM p_actor)
 OR (scope='team' AND s->>'ownerId' IS DISTINCT FROM p_actor AND NOT EXISTS(
  SELECT 1 FROM public.erp_member_scope_team_links l WHERE l.manager_member_id=p_actor AND l.visible_member_id=s->>'ownerId'))
 OR scope NOT IN ('all','own','team') OR EXISTS(
  SELECT 1 FROM public.erp_order_page_member_visibility v WHERE v.member_id=p_actor
    AND v.page_key='orders.operations' AND v.enabled AND NOT coalesce(s->>'ownerId'=ANY(v.owner_ids),false))
 THEN RAISE EXCEPTION 'Order is outside your edit scope.' USING ERRCODE='42501'; END IF;
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 IF s->>'type' IS DISTINCT FROM 'Request Products'
   AND erp_order_handoff_private.normal(s->>'type') IS DISTINCT FROM 'requestproducts'
 OR s->>'valid' IS DISTINCT FROM 'true' OR s->>'approved' IS DISTINCT FROM 'true'
 OR s->>'progressed' IS DISTINCT FROM 'true'
 OR EXISTS(SELECT 1 FROM public.orders r WHERE r.order_number::text=p_number AND erp_order_handoff_private.archived(to_jsonb(r)))
 THEN RAISE EXCEPTION 'This amendment requires an active, previously received Request Products order with a verified owner.' USING ERRCODE='23514'; END IF;
 IF h.order_number IS NOT NULL AND h.document IS DISTINCT FROM s->'document'
 THEN RAISE EXCEPTION 'The existing Warehouse approval already differs from the order. Reconcile it before amending.' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM erp_order_amend_private.amendments x WHERE x.order_number=p_number AND x.status IN ('review','accounts'))
 THEN RAISE EXCEPTION 'An amendment is already waiting for approval on this order.' USING ERRCODE='23514'; END IF;
 FOR line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
   IF jsonb_typeof(line->'qty') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Enter a valid requested quantity.' USING ERRCODE='22023'; END IF;
   q:=(line->>'qty')::numeric;
   IF q<0 OR q>1000000000 OR q<>round(q,6) THEN RAISE EXCEPTION 'Invalid requested quantity.' USING ERRCODE='22023'; END IF;
   rowid:=line->>'id';
   IF rowid IS NOT NULL THEN
     SELECT * INTO o FROM public.orders r WHERE r.id::text=rowid AND r.order_number::text=p_number;
     IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s->'items') i WHERE i->>'id'=rowid)
       OR EXISTS(SELECT 1 FROM jsonb_array_elements(normalized) i WHERE i->>'id'=rowid)
     THEN RAISE EXCEPTION 'Only current approved components can be amended.' USING ERRCODE='23514'; END IF;
     previous:=coalesce(o.quantity_edited_by_supervisor,o.quantity_requested,o.quantity_progress,0);
     IF jsonb_typeof(line->'expected') IS DISTINCT FROM 'number' OR previous IS DISTINCT FROM (line->>'expected')::numeric THEN
       RAISE EXCEPTION 'Requested quantity changed. Reopen the order before saving.' USING ERRCODE='23514'; END IF;
     received:=coalesce(o.quantity_received_by_operations,0);
     prepared:=coalesce((h.prepared->>rowid)::numeric,received);
     IF q<greatest(received,prepared) THEN RAISE EXCEPTION 'Requested quantity cannot be below what was already prepared or received.' USING ERRCODE='23514'; END IF;
     IF erp_order_handoff_private.normal(o.status::text) IN ('arrived','delivered','received') AND q<>previous
     THEN RAISE EXCEPTION 'For a delivered component, use Add component for extra units.' USING ERRCODE='23514'; END IF;
     IF q=previous THEN CONTINUE; END IF;
     normalized:=normalized||jsonb_build_array(jsonb_build_object('id',rowid,'name',o.product_name,'before',previous,'qty',q,'unitPrice',coalesce(o.unit_price,0)));
   ELSE
     IF q<=0 OR NOT coalesce(line->>'productId' ~ '^[A-Za-z0-9_-]{1,128}$',false)
       OR nullif(btrim(line->>'name'),'') IS NULL OR length(line->>'name')>400
       OR jsonb_typeof(line->'unitPrice') IS DISTINCT FROM 'number' OR (line->>'unitPrice')::numeric NOT BETWEEN 0 AND 1000000000
     THEN RAISE EXCEPTION 'Choose a valid catalog component and quantity.' USING ERRCODE='22023'; END IF;
     normalized:=normalized||jsonb_build_array(jsonb_build_object('productId',line->>'productId','name',line->>'name',
       'qty',q,'unitPrice',(line->>'unitPrice')::numeric,'url',line->>'url','tag',line->>'tag'));
   END IF;
 END LOOP;
 IF normalized='[]' THEN RAISE EXCEPTION 'There are no quantity or component changes to submit.' USING ERRCODE='22023'; END IF;
 req:=erp_approvals_private.review_current_v1(p_number);
 IF req.id IS NOT NULL AND req.status<>'approved' THEN RAISE EXCEPTION 'The original review is still open.' USING ERRCODE='23514'; END IF;
 IF req.id IS NOT NULL THEN workflow:=req.workflow_snapshot; ELSE
   cfg:=erp_approvals_private.settings_current_v1('orders.review.request_products');
   IF cfg->>'requireSignature'='true' THEN
     workflow:=jsonb_build_object('mode',cfg->>'mode','approvers',cfg->'approvers','policyRevision',cfg->>'revision');
   ELSE
     SELECT jsonb_build_object('mode','single','approvers',coalesce(jsonb_agg(jsonb_build_object('memberId',t.actor,'label',erp_order_amend_private.actor_name(t.actor))),'[]')) INTO workflow
     FROM (SELECT DISTINCT x.team_member_id::text actor FROM public.team_member_sv_schools x
       WHERE x.visible_team_member_id::text=s->>'ownerId' AND erp_approvals_private.review_grants_v1(x.team_member_id::text,
       ARRAY['orders.review.view','orders.review.view_details','orders.review.approve','orders.review.bulk_approve'])
       AND erp_order_amend_private.visible(x.team_member_id::text,'review',p_number,s->>'ownerId') ORDER BY 1 LIMIT 30) t;
   END IF;
 END IF;
 IF NOT coalesce(jsonb_array_length(workflow->'approvers')>0,false) THEN
   RAISE EXCEPTION 'No eligible Orders Review approver was found.' USING ERRCODE='23514'; END IF;
 INSERT INTO erp_order_amend_private.amendments(order_number,owner_id,author_id,baseline,document)
 VALUES(p_number,s->>'ownerId',p_actor,erp_order_amend_private.snapshot(p_number),
 jsonb_build_object('orderNumber',p_number,'orderOwner',s->>'owner','purpose','Operations amendment after receipt','lines',normalized))
 RETURNING * INTO a;
 result:=public.erp_approval_start_v1('orders.review.request_products','order-amendment:'||a.id,a.owner_id,p_actor,actor_name,a.document,workflow,NULL,'submit');
 IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Could not start amendment review.' USING ERRCODE='23514'; END IF;
 UPDATE erp_order_amend_private.amendments SET review_id=(result#>>'{request,id}')::bigint WHERE id=a.id;
 RETURN jsonb_build_object('ok',true,'amendment',a.id::text,'orderNumber',p_number,'status','review');
END $f$;

CREATE OR REPLACE FUNCTION public.erp_list_order_amendments_v1(p_actor text,p_mode text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
 SELECT coalesce(jsonb_agg(z.item),'[]'::jsonb) FROM (
   SELECT jsonb_build_object('id',a.id::text,'orderNumber',a.order_number,'document',a.document,'status',a.status,
    'revision',a.baseline,'canSign',CASE WHEN p_mode='review' THEN erp_approvals_private.can_decide_v1(a.review_id,p_actor)
      ELSE erp_order_handoff_private.page_access(p_actor,'accounts',true) END,
    'stale',a.baseline IS DISTINCT FROM erp_order_amend_private.snapshot(a.order_number)) item
   FROM erp_order_amend_private.amendments a
   WHERE a.status=p_mode AND erp_order_amend_private.visible(p_actor,p_mode,a.order_number,a.owner_id)
     AND (p_mode<>'review' OR EXISTS(SELECT 1 FROM erp_approvals_private.assignments g WHERE g.request_id=a.review_id AND g.member_id=p_actor))
   ORDER BY a.id DESC LIMIT 50
 ) z
$f$;

CREATE OR REPLACE FUNCTION public.erp_decide_order_amendment_v1(
 p_actor text,p_mode text,p_id text,p_baseline text,p_signature text,p_decision text,p_confirmed boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE a erp_order_amend_private.amendments; req erp_approvals_private.requests; result jsonb;
 actor_name text; sign_version bigint; s jsonb; h erp_order_handoff_private.handoffs;
 line jsonb; o public.orders; seed public.orders; product_row public.orders; qty numeric; prepared jsonb;
BEGIN
 IF NOT coalesce(p_id~'^[1-9][0-9]{0,17}$' AND p_mode IN ('review','accounts') AND p_decision IN ('approve','reject')
   AND p_baseline~'^[a-f0-9]{32}$' AND p_confirmed,false) THEN RAISE EXCEPTION 'Confirm the current amendment first.' USING ERRCODE='22023'; END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO a FROM erp_order_amend_private.amendments WHERE id=p_id::bigint;
 IF NOT FOUND THEN RAISE EXCEPTION 'Amendment not found.' USING ERRCODE='42501'; END IF;
 PERFORM erp_approvals_private.review_lock_v1(a.order_number);
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-order-page:'||p_actor||':orders.'||p_mode,0));
 SELECT * INTO a FROM erp_order_amend_private.amendments WHERE id=p_id::bigint FOR UPDATE;
 IF NOT erp_order_amend_private.visible(p_actor,p_mode,a.order_number,a.owner_id)
 THEN RAISE EXCEPTION 'Amendment access is required.' USING ERRCODE='42501'; END IF;
 IF p_mode='review' AND NOT erp_approvals_private.review_grants_v1(p_actor,
   ARRAY['orders.review.view','orders.review.view_details','orders.review.approve','orders.review.bulk_approve'])
 OR p_mode='accounts' AND NOT erp_order_handoff_private.page_access(p_actor,'accounts',true) THEN
   RAISE EXCEPTION 'Approval access is required.' USING ERRCODE='42501';
 END IF;
 IF a.status<>p_mode OR a.baseline<>p_baseline THEN RAISE EXCEPTION 'Amendment changed. Refresh the list.' USING ERRCODE='23514'; END IF;
 SELECT * INTO req FROM erp_approvals_private.requests WHERE id=a.review_id;
 IF p_mode='review' AND NOT erp_approvals_private.can_decide_v1(req.id,p_actor) THEN RAISE EXCEPTION 'You are not the current approver.' USING ERRCODE='42501'; END IF;
 IF p_decision='approve' AND a.baseline IS DISTINCT FROM erp_order_amend_private.snapshot(a.order_number) THEN
   RAISE EXCEPTION 'Order or Warehouse quantities changed. Decline this amendment and submit it again from Operations.' USING ERRCODE='23514';
 END IF;
 actor_name:=erp_order_amend_private.actor_name(p_actor);
 IF p_mode='review' THEN
   result:=public.erp_approval_decide_v1(req.id::text,req.action_key,req.subject_key,p_actor,actor_name,p_decision,
     CASE WHEN p_decision='reject' THEN 'Amendment declined; original order unchanged.' END,
     true,req.document_revision,p_signature,a.owner_id,a.document);
   IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Could not sign amendment (%).',result->>'code' USING ERRCODE='23514'; END IF;
   IF result#>>'{request,status}' IN ('approved','rejected') THEN
     UPDATE erp_order_amend_private.amendments SET status=CASE WHEN p_decision='approve' THEN 'accounts' ELSE 'rejected' END WHERE id=a.id;
   END IF;
   RETURN jsonb_build_object('ok',true,'status',result#>>'{request,status}');
 END IF;
 IF req.status<>'approved' THEN RAISE EXCEPTION 'Orders Review approval is required first.' USING ERRCODE='23514'; END IF;
 IF p_decision='reject' THEN
   UPDATE erp_order_amend_private.amendments SET status='rejected',accounts_by=p_actor,accounts_at=now() WHERE id=a.id;
   RETURN jsonb_build_object('ok',true,'status','rejected');
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-signature-version:'||p_actor,0));
 SELECT id INTO sign_version FROM erp_signatures_private.versions WHERE member_id=p_actor ORDER BY id DESC LIMIT 1;
 IF sign_version IS NULL OR sign_version::text IS DISTINCT FROM p_signature THEN
   RAISE EXCEPTION 'Your signature is missing or changed. Reopen Sign & Approve.' USING ERRCODE='23514'; END IF;
 SELECT * INTO seed FROM public.orders x WHERE x.order_number::text=a.order_number ORDER BY x.id LIMIT 1;
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=a.order_number;
 -- Grandfather only already received quantities for an old whole-order
 -- handoff; never infer preparation for the remaining or newly requested stock.
 SELECT jsonb_object_agg(x.id::text,to_jsonb(greatest(coalesce((h.prepared->>x.id::text)::numeric,0),
   coalesce(x.quantity_received_by_operations,0)))) INTO prepared
   FROM public.orders x WHERE x.order_number::text=a.order_number;
 INSERT INTO erp_order_amend_private.apply_context VALUES(a.order_number,txid_current());
 FOR line IN SELECT value FROM jsonb_array_elements(a.document->'lines') LOOP
   qty:=(line->>'qty')::numeric;
   IF line ? 'id' THEN
     SELECT * INTO STRICT o FROM public.orders x WHERE x.id::text=line->>'id' AND x.order_number::text=a.order_number;
     UPDATE public.orders SET quantity_requested=qty,quantity_progress=qty,quantity_edited_by_supervisor=NULL,
       quantity_remaining=qty-coalesce(o.quantity_received_by_operations,0) WHERE id=o.id;
   ELSE
     -- Explicit column allowlist: no old receipt, receiver, stock source, or
     -- delivered status can be inherited by the added component.
     product_row:=jsonb_populate_record(NULL::public.orders,jsonb_build_object('product_id',line->>'productId'));
     INSERT INTO public.orders(order_number,order_type,team_member_id,team_member_name,
       product_id,product_name,product_url,product_tag,unit_price,reason,
       priority_level,requested_delivery_date,notion_created_time,quantity_requested,quantity_progress,
       quantity_remaining,quantity_received_by_operations,status,sv_approval)
     VALUES(seed.order_number,seed.order_type,seed.team_member_id,seed.team_member_name,
       product_row.product_id,line->>'name',line->>'url',line->>'tag',(line->>'unitPrice')::numeric,
       seed.reason,seed.priority_level,seed.requested_delivery_date,seed.notion_created_time,qty,qty,qty,0,'In progress','Approved');
   END IF;
 END LOOP;
 s:=erp_order_handoff_private.source(a.order_number);
 IF s->>'valid' IS DISTINCT FROM 'true' OR s->>'approved' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Could not attach the approved amendment to the original order.' USING ERRCODE='23514';
 END IF;
 -- Archive neither old Warehouse events nor the signature version. Rebase
 -- operational readiness; the NEW Accounts signature covers only the delta.
 INSERT INTO erp_order_handoff_private.handoffs(order_number,document,prepared,accounts_by,accounts_name,accounts_at)
 VALUES(a.order_number,s->'document',coalesce(prepared,'{}'),p_actor,actor_name,now())
 ON CONFLICT(order_number) DO UPDATE SET document=excluded.document,prepared=excluded.prepared;
 INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_id,actor_name,document,accounts_signature_version_id)
 VALUES(a.order_number,'accounts_approved',p_actor,actor_name,a.document||jsonb_build_object('amendmentId',a.id::text),sign_version);
 UPDATE erp_order_amend_private.amendments SET status='applied',accounts_by=p_actor,accounts_at=now(),accounts_signature=sign_version,
   approved_source=erp_approvals_private.review_source_v1(a.order_number)->'document' WHERE id=a.id;
 DELETE FROM erp_order_amend_private.apply_context WHERE order_number=a.order_number;
 RETURN jsonb_build_object('ok',true,'status','applied','orderNumber',a.order_number);
END $f$;

REVOKE ALL ON FUNCTION public.erp_stage_order_amendment_v1(text,text[],text,jsonb),
 public.erp_list_order_amendments_v1(text,text),
 public.erp_decide_order_amendment_v1(text,text,text,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_stage_order_amendment_v1(text,text[],text,jsonb),
 public.erp_list_order_amendments_v1(text,text),
 public.erp_decide_order_amendment_v1(text,text,text,text,text,text,boolean) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
