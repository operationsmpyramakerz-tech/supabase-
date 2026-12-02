-- ERP Pyramakerz | Authorized permanent deletion of signed orders.
-- Install after Orders Review Sign & Approve V1 and before deploying the
-- matching app patch. Installation itself deletes NO order or signature.
-- An explicit Delete grant plus existing page/action/data-scope checks is
-- required for the protected path; generic edits/undo cannot use this bypass.
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('erp_approvals_private.review_identity_guard_v1()') IS NULL
    OR to_regprocedure('erp_approvals_private.review_current_v1(text)') IS NULL
    OR to_regclass('public.erp_member_feature_grants') IS NULL THEN
    RAISE EXCEPTION 'Install Orders Review signing and Advanced Permissions first.';
  END IF;
END $$;

-- Transaction-local authorization, not a client-settable session variable.
-- Rows are inserted and removed within the same transaction; rollback removes
-- them too. No browser/account, even service_role, can access this table directly.
CREATE TABLE IF NOT EXISTS erp_approvals_private.order_delete_context_v1 (
  transaction_id bigint PRIMARY KEY,
  order_number text NOT NULL,
  component_ids text[] NOT NULL
);
CREATE TABLE IF NOT EXISTS erp_approvals_private.order_delete_audit_v1 (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_number text NOT NULL,
  component_ids text[] NOT NULL,
  actor_member_id text NOT NULL,
  actor_name text NOT NULL,
  permission_key text NOT NULL,
  approval_protected boolean NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE erp_approvals_private.order_delete_context_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_approvals_private.order_delete_audit_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE erp_approvals_private.order_delete_context_v1, erp_approvals_private.order_delete_audit_v1
 FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE erp_approvals_private.order_delete_audit_v1_id_seq FROM PUBLIC, anon, authenticated, service_role;

-- Only change the protected DELETE branch. Every UPDATE/identity/fulfillment/
-- rejection guard remains exactly as in the original migration.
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

-- Service-role only. The authenticated app performs its usual permission and
-- scope checks; the DB verifies the current explicit grant for protected orders,
-- then locks and verifies every component before deleting and auditing together.
CREATE OR REPLACE FUNCTION public.erp_order_authorized_delete_v1(
  p_number text, p_ids text[], p_expected jsonb, p_actor text, p_actor_name text,
  p_permission text, p_atomic boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  requested integer; affected integer; saved_count integer; locked_snapshot jsonb;
  r erp_approvals_private.requests%ROWTYPE; protected boolean := false;
  profile_enabled boolean; delete_scope text; view_scope text; view_allowed boolean;
  scope_marker boolean; scope_rank integer;
  module_key text; atomic_result jsonb;
BEGIN
  requested:=coalesce(cardinality(p_ids),0);
  IF p_number IS NULL OR p_number !~ '^[0-9]+$'
    OR requested NOT BETWEEN 1 AND 999
    OR jsonb_typeof(p_expected) IS DISTINCT FROM 'object'
    OR EXISTS (SELECT 1 FROM unnest(p_ids) i WHERE i IS NULL OR i !~ '^[0-9]+$' OR NOT (p_expected ? i))
    OR (SELECT count(DISTINCT i) FROM unnest(p_ids) i)<>requested
    OR p_actor IS NULL OR length(p_actor) NOT BETWEEN 1 AND 128
    OR p_actor_name IS NULL OR length(btrim(p_actor_name)) NOT BETWEEN 1 AND 160
    OR p_permission IS NULL OR p_permission NOT IN ('orders.operations.delete','orders.my.delete','orders.maintenance.delete')
    OR p_atomic IS NULL
  THEN RAISE EXCEPTION 'Invalid authorized delete request.' USING ERRCODE='22023'; END IF;

  PERFORM set_config('lock_timeout','5s',true);
  LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
  SELECT count(*)::integer,coalesce(jsonb_object_agg(o.id::text,jsonb_build_object(
    'status',to_jsonb(o)->'status','team_member_id',to_jsonb(o)->'team_member_id',
    'team_member_name',to_jsonb(o)->'team_member_name',
    'quantity_requested',to_jsonb(o)->'quantity_requested','quantity_progress',to_jsonb(o)->'quantity_progress',
    'quantity_remaining',to_jsonb(o)->'quantity_remaining',
    'quantity_received_by_operations',to_jsonb(o)->'quantity_received_by_operations',
    'quantity_edited_by_supervisor',to_jsonb(o)->'quantity_edited_by_supervisor'
  )),'{}'::jsonb) INTO saved_count,locked_snapshot
  FROM public.orders o WHERE o.order_number::text=p_number;
  IF saved_count<>requested OR locked_snapshot IS DISTINCT FROM p_expected
  THEN RAISE EXCEPTION 'Order snapshot changed or selection incomplete.' USING ERRCODE='P0001'; END IF;

  IF p_permission='orders.maintenance.delete' AND EXISTS (
    SELECT 1 FROM public.orders o WHERE o.order_number::text=p_number
    AND lower(regexp_replace(coalesce(o.order_type::text,''),'[^a-zA-Z]','','g'))<>'requestmaintenance'
  ) THEN RAISE EXCEPTION 'Maintenance scope does not contain this order.' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.team_members m WHERE m.id::text=p_actor
    AND coalesce(to_jsonb(m)->>'is_active','true')<>'false')
  THEN RAISE EXCEPTION 'Active delete actor required.' USING ERRCODE='42501'; END IF;

  r:=erp_approvals_private.review_current_v1(p_number);
  protected:=r.id IS NOT NULL AND (r.status IN ('approved','rejected') OR EXISTS(
    SELECT 1 FROM erp_approvals_private.decisions d WHERE d.request_id=r.id AND d.decision='approve'));
  module_key:=left(p_permission,length(p_permission)-length('.delete'));
  SELECT enabled INTO profile_enabled FROM public.erp_member_feature_profiles WHERE team_member_id=p_actor FOR SHARE;
  SELECT data_scope INTO delete_scope FROM public.erp_member_feature_grants
    WHERE team_member_id=p_actor AND permission_key=p_permission AND is_allowed IS TRUE FOR SHARE;
  SELECT is_allowed,data_scope INTO view_allowed,view_scope FROM public.erp_member_feature_grants
    WHERE team_member_id=p_actor AND permission_key=module_key||'.view' FOR SHARE;
  SELECT EXISTS(SELECT 1 FROM public.erp_member_feature_grants WHERE team_member_id=p_actor
    AND permission_key=module_key||'.__scoped' AND is_allowed IS TRUE) INTO scope_marker;
  -- Operations/My already require explicit grants. Maintenance retains its
  -- existing legacy page/password mode ONLY for unprotected orders.
  IF protected OR p_permission<>'orders.maintenance.delete'
      OR (profile_enabled IS TRUE AND (view_allowed IS NOT NULL OR scope_marker)) THEN
    IF profile_enabled IS DISTINCT FROM TRUE OR delete_scope IS NULL
      OR view_allowed IS FALSE
      OR ((p_permission<>'orders.maintenance.delete' OR scope_marker) AND view_allowed IS DISTINCT FROM TRUE)
    THEN RAISE EXCEPTION 'Explicit Delete permission required.' USING ERRCODE='42501'; END IF;
    IF NOT scope_marker THEN
      IF delete_scope<>'all' OR coalesce(view_scope,'all')<>'all'
        THEN RAISE EXCEPTION 'Order scope is not allowed.' USING ERRCODE='42501'; END IF;
    ELSE
      IF delete_scope NOT IN ('own','team','all') OR coalesce(view_scope,'') NOT IN ('own','team','all')
        THEN RAISE EXCEPTION 'Order scope is not allowed.' USING ERRCODE='42501'; END IF;
      scope_rank:=least(
        CASE delete_scope WHEN 'own' THEN 0 WHEN 'team' THEN 1 ELSE 2 END,
        CASE view_scope WHEN 'own' THEN 0 WHEN 'team' THEN 1 ELSE 2 END);
      IF scope_rank=0 AND EXISTS (SELECT 1 FROM public.orders o
        WHERE o.order_number::text=p_number AND o.team_member_id::text IS DISTINCT FROM p_actor)
        THEN RAISE EXCEPTION 'Order scope is not allowed.' USING ERRCODE='42501'; END IF;
      IF scope_rank=1 THEN
        IF to_regclass('public.erp_member_scope_team_links') IS NULL
          THEN RAISE EXCEPTION 'Team scope is unavailable.' USING ERRCODE='42501'; END IF;
        IF EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number::text=p_number
          AND o.team_member_id::text IS DISTINCT FROM p_actor
          AND NOT EXISTS (SELECT 1 FROM public.erp_member_scope_team_links t
             WHERE t.manager_member_id=p_actor AND t.visible_member_id=o.team_member_id::text))
        THEN RAISE EXCEPTION 'Order scope is not allowed.' USING ERRCODE='42501'; END IF;
      END IF;
    END IF;
  END IF;

  INSERT INTO erp_approvals_private.order_delete_context_v1(transaction_id,order_number,component_ids)
    VALUES(txid_current(),p_number,p_ids);
  IF p_atomic THEN
    -- Keep the optional existing atomic RPC contract; never fall back when it fails.
    EXECUTE 'SELECT public.erp_atomic_order_action($1,$2,$3,$4)' INTO atomic_result
      USING p_number,p_ids,'delete',p_expected;
    IF atomic_result->>'ok' IS DISTINCT FROM 'true'
      OR atomic_result->>'action' IS DISTINCT FROM 'delete'
      OR (atomic_result->>'affected')::integer IS DISTINCT FROM requested
    THEN RAISE EXCEPTION 'Atomic delete incomplete.' USING ERRCODE='P0001'; END IF;
    affected:=requested;
  ELSE
    DELETE FROM public.orders o WHERE o.order_number::text=p_number AND o.id::text=ANY(p_ids);
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected<>requested THEN RAISE EXCEPTION 'Order deletion incomplete.' USING ERRCODE='P0001'; END IF;
  END IF;
  DELETE FROM erp_approvals_private.order_delete_context_v1 WHERE transaction_id=txid_current();
  INSERT INTO erp_approvals_private.order_delete_audit_v1(
    order_number,component_ids,actor_member_id,actor_name,permission_key,approval_protected)
    VALUES(p_number,p_ids,p_actor,btrim(p_actor_name),p_permission,protected);
  -- Approval records, signatures, previous history and inventory are not deleted.
  RETURN jsonb_build_object('ok',true,'affected',affected,'historyRecorded',true);
END $$;
REVOKE ALL ON FUNCTION erp_approvals_private.review_identity_guard_v1()
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_order_authorized_delete_v1(text,text[],jsonb,text,text,text,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.erp_order_authorized_delete_v1(text,text[],jsonb,text,text,text,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
