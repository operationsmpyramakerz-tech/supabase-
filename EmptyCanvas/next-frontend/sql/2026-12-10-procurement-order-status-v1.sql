-- Durable purchasing/receipt status; no inventory or preparation mutations.
-- Requires 2026-12-10-procurement-shortages-v1.sql. Existing open referrals
-- start as Not Started. Do not infer a purchase or receipt from preparation.
BEGIN;
ALTER TABLE erp_order_handoff_private.procurement_referrals
 ADD COLUMN IF NOT EXISTS purchased_at timestamptz,
 ADD COLUMN IF NOT EXISTS purchased_by text,
 ADD COLUMN IF NOT EXISTS purchased_snapshot jsonb,
 ADD COLUMN IF NOT EXISTS received_at timestamptz,
 ADD COLUMN IF NOT EXISTS received_by text;
CREATE INDEX IF NOT EXISTS procurement_waiting_receipt_idx
 ON erp_order_handoff_private.procurement_referrals(id DESC)
 WHERE purchased_at IS NOT NULL AND received_at IS NULL;
CREATE INDEX IF NOT EXISTS procurement_received_idx
 ON erp_order_handoff_private.procurement_referrals(id DESC) WHERE received_at IS NOT NULL;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_can_buy(p_member text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT erp_order_handoff_private.procurement_access(p_member) AND EXISTS (
  SELECT 1 FROM public.app_pages p JOIN public.team_member_page_access a ON a.page_id::text=p.id::text
  WHERE p.page_key='procurement-orders' AND p.route_path='/next/procurement-orders'
   AND p.is_active AND p.is_assignable AND a.is_enabled AND a.team_member_id::text=p_member
   AND lower(btrim(a.access_level::text)) IN ('edit','admin')
 )
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_payload(p_ref erp_order_handoff_private.procurement_referrals)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE snapshot jsonb; st text;
BEGIN
 IF p_ref.received_at IS NOT NULL THEN st:='delivered';
 ELSIF p_ref.purchased_at IS NOT NULL THEN st:='purchased';
 ELSE st:='not_started'; END IF;
 IF st='not_started' THEN
   snapshot:=erp_order_handoff_private.procurement_live(p_ref.order_number,p_ref.accounts_at,p_ref.quantities);
 ELSE
   snapshot:=p_ref.purchased_snapshot;
 END IF;
 IF snapshot IS NULL THEN RETURN NULL; END IF;
 RETURN snapshot || jsonb_build_object('referralId',p_ref.id::text,'state',st,'sentAt',p_ref.sent_at,
  'purchasedAt',p_ref.purchased_at,'receivedAt',p_ref.received_at,
  'revision',md5(jsonb_build_array(p_ref.id,st,snapshot)::text));
END $$;

CREATE OR REPLACE FUNCTION public.erp_procurement_orders_v2(p_member text,p_mode text,p_tab text,p_number text,p_before bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb; can_buy boolean:=false;
BEGIN
 IF p_mode='warehouse' THEN
  IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
   THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
  IF p_tab IS DISTINCT FROM 'purchased'
   THEN RAISE EXCEPTION 'Invalid Warehouse receipt filter.' USING ERRCODE='22023'; END IF;
 ELSIF p_mode='procurement' THEN
  IF erp_order_handoff_private.procurement_access(p_member) IS NOT TRUE
   THEN RAISE EXCEPTION 'Procurement Orders access required.' USING ERRCODE='42501'; END IF;
  can_buy:=erp_order_handoff_private.procurement_can_buy(p_member);
 ELSE RAISE EXCEPTION 'Invalid workspace.' USING ERRCODE='22023'; END IF;
 IF p_tab IS NULL OR p_tab NOT IN ('not_started','purchased','delivered','any')
  OR (p_tab='any' AND p_number IS NULL)
  OR (p_number IS NOT NULL AND p_number!~'^[1-9][0-9]{0,9}$') OR (p_before IS NOT NULL AND p_before<1)
  THEN RAISE EXCEPTION 'Invalid order filter.' USING ERRCODE='22023'; END IF;
 WITH candidates AS MATERIALIZED (
  SELECT r.id,r AS ref FROM erp_order_handoff_private.procurement_referrals r
  WHERE (p_number IS NULL OR r.order_number=p_number) AND (p_before IS NULL OR r.id<p_before)
    AND CASE p_tab WHEN 'not_started' THEN r.purchased_at IS NULL
      WHEN 'purchased' THEN r.purchased_at IS NOT NULL AND r.received_at IS NULL
      WHEN 'delivered' THEN r.received_at IS NOT NULL ELSE true END
  ORDER BY id DESC LIMIT 31
 ), scanned AS MATERIALIZED (
  SELECT * FROM candidates ORDER BY id DESC LIMIT 30
 ), projected AS MATERIALIZED (
  SELECT id,erp_order_handoff_private.procurement_payload(ref) item FROM scanned
 )
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY id DESC)
    FILTER(WHERE item IS NOT NULL),'[]'::jsonb),
    'cursor',CASE WHEN (SELECT count(*) FROM candidates)>30 THEN (SELECT min(id)::text FROM scanned) END,
    'canPurchase',can_buy,'canReceive',p_mode='warehouse') INTO result FROM projected;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.erp_procurement_transition_v1(p_member text,p_id bigint,p_action text,p_revision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ref erp_order_handoff_private.procurement_referrals; current_payload jsonb; expected text;
BEGIN
 IF p_id IS NULL OR p_id<1 OR NOT coalesce(p_revision~'^[a-f0-9]{32}$',false)
   OR p_action IS NULL OR p_action NOT IN ('purchase','receive')
  THEN RAISE EXCEPTION 'Invalid status action.' USING ERRCODE='22023'; END IF;
 IF p_action='purchase' THEN
  IF erp_order_handoff_private.procurement_can_buy(p_member) IS NOT TRUE
   THEN RAISE EXCEPTION 'Procurement edit access required.' USING ERRCODE='42501'; END IF;
  -- Same lock order as Warehouse preparation. The list reviewed in the UI
  -- must match the live shortages at the moment the purchase is recorded.
  LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
  IF erp_order_handoff_private.procurement_can_buy(p_member) IS NOT TRUE
   THEN RAISE EXCEPTION 'Procurement edit access required.' USING ERRCODE='42501'; END IF;
  expected:='not_started';
 ELSE
  IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
   THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
  expected:='purchased';
 END IF;
 SELECT * INTO ref FROM erp_order_handoff_private.procurement_referrals WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','The referral is no longer available. Refresh and try again.'); END IF;
 current_payload:=erp_order_handoff_private.procurement_payload(ref);
 IF current_payload IS NULL OR current_payload->>'state' IS DISTINCT FROM expected
    OR current_payload->>'revision' IS DISTINCT FROM p_revision THEN
  RETURN jsonb_build_object('ok',false,'error','Status or quantities changed. Refresh and review before confirming.');
 END IF;
 IF p_action='purchase' THEN
  UPDATE erp_order_handoff_private.procurement_referrals SET purchased_at=now(),purchased_by=p_member,
   purchased_snapshot=current_payload-ARRAY['referralId','state','sentAt','purchasedAt','receivedAt','revision']
  WHERE id=p_id;
  RETURN jsonb_build_object('ok',true,'state','purchased');
 ELSE
  IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
   THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
  UPDATE erp_order_handoff_private.procurement_referrals SET received_at=now(),received_by=p_member WHERE id=p_id;
  RETURN jsonb_build_object('ok',true,'state','delivered');
 END IF;
END $$;

REVOKE ALL ON FUNCTION erp_order_handoff_private.procurement_can_buy(text),
 erp_order_handoff_private.procurement_payload(erp_order_handoff_private.procurement_referrals)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_procurement_orders_v2(text,text,text,text,bigint),
 public.erp_procurement_transition_v1(text,bigint,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_procurement_orders_v2(text,text,text,text,bigint),
 public.erp_procurement_transition_v1(text,bigint,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
