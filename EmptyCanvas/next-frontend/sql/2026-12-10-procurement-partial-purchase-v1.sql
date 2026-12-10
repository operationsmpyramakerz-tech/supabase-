-- Cumulative per-component purchase and Warehouse receipt, separate from stock.
-- Existing purchased/delivered referrals retain their previous state and data.
BEGIN;
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.procurement_components (
 referral_id bigint PRIMARY KEY REFERENCES erp_order_handoff_private.procurement_referrals(id),
 summary jsonb NOT NULL,
 purchased jsonb NOT NULL DEFAULT '{}'::jsonb,
 received jsonb NOT NULL DEFAULT '{}'::jsonb,
 purchased_at timestamptz NOT NULL, purchased_by text NOT NULL,
 received_at timestamptz, received_by text
);
REVOKE ALL ON erp_order_handoff_private.procurement_components FROM PUBLIC,anon,authenticated,service_role;

-- Do not let a stale browser on the old whole-order workflow mark a
-- partially purchased referral complete during a rolling deployment.
CREATE OR REPLACE FUNCTION erp_order_handoff_private.guard_legacy_procurement_completion()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM erp_order_handoff_private.procurement_components WHERE referral_id=OLD.id)
    AND (NEW.purchased_at IS DISTINCT FROM OLD.purchased_at OR NEW.received_at IS DISTINCT FROM OLD.received_at)
 THEN RAISE EXCEPTION 'Status changed. Refresh and review the updated quantities.' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION erp_order_handoff_private.guard_legacy_procurement_completion() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS erp_guard_legacy_procurement_completion ON erp_order_handoff_private.procurement_referrals;
CREATE TRIGGER erp_guard_legacy_procurement_completion BEFORE UPDATE OF purchased_at,received_at
 ON erp_order_handoff_private.procurement_referrals FOR EACH ROW
 EXECUTE FUNCTION erp_order_handoff_private.guard_legacy_procurement_completion();

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_component_panel(
 r erp_order_handoff_private.procurement_referrals, p_tab text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE c erp_order_handoff_private.procurement_components; base jsonb; items jsonb; st text:=p_tab;
BEGIN
 SELECT * INTO c FROM erp_order_handoff_private.procurement_components WHERE referral_id=r.id;
 IF c.referral_id IS NULL THEN
  base:=erp_order_handoff_private.procurement_payload(r);
  IF p_tab='any' OR base->>'state'=p_tab THEN RETURN base; END IF;
  RETURN NULL;
 END IF;
 IF p_tab='any' THEN
  RETURN coalesce(erp_order_handoff_private.procurement_component_panel(r,'not_started'),
    erp_order_handoff_private.procurement_component_panel(r,'purchased'),
    erp_order_handoff_private.procurement_component_panel(r,'delivered'));
 END IF;
 IF st='not_started' THEN
  base:=erp_order_handoff_private.procurement_live(r.order_number,r.accounts_at,r.quantities);
  SELECT jsonb_agg(item || jsonb_build_object('qty',balance) ORDER BY lower(item->>'name'),item->>'id') INTO items
  FROM jsonb_array_elements(base->'items') item
  CROSS JOIN LATERAL (SELECT coalesce((c.purchased->(item->>'id')->>'qty')::numeric,0) bought,
   coalesce((c.received->>(item->>'id'))::numeric,0) received) q
  CROSS JOIN LATERAL (SELECT least((r.quantities->>(item->>'id'))::numeric-q.bought,
     (item->>'qty')::numeric-(q.bought-q.received)) balance) b
  WHERE balance>0;
 ELSE
  SELECT jsonb_agg(value || jsonb_build_object('qty',balance) ORDER BY lower(value->>'name'),key) INTO items
  FROM jsonb_each(c.purchased)
  CROSS JOIN LATERAL (SELECT coalesce((c.received->>key)::numeric,0) received) q
  CROSS JOIN LATERAL (SELECT CASE WHEN st='purchased' THEN (value->>'qty')::numeric-q.received
    ELSE q.received END balance) b
  WHERE balance>0;
 END IF;
 IF items IS NULL THEN RETURN NULL; END IF;
 RETURN c.summary || jsonb_build_object('referralId',r.id::text,'state',st,'sentAt',r.sent_at,
   'purchasedAt',c.purchased_at,'receivedAt',c.received_at,'items',items,
   'revision',md5(jsonb_build_array(r.id,st,items,c.purchased,c.received)::text));
END $$;

CREATE OR REPLACE FUNCTION public.erp_procurement_orders_v3(p_member text,p_mode text,p_tab text,p_number text,p_before bigint,p_id bigint DEFAULT NULL)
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
  OR (p_tab='any' AND (p_number IS NULL OR p_id IS NOT NULL))
  OR (p_number IS NOT NULL AND p_number!~'^[1-9][0-9]{0,9}$') OR (p_before IS NOT NULL AND p_before<1)
  OR (p_id IS NOT NULL AND p_id<1)
  THEN RAISE EXCEPTION 'Invalid order filter.' USING ERRCODE='22023'; END IF;
 WITH candidates AS MATERIALIZED (
  SELECT r.id,r AS ref FROM erp_order_handoff_private.procurement_referrals r
  LEFT JOIN erp_order_handoff_private.procurement_components c ON c.referral_id=r.id
  WHERE (p_number IS NULL OR r.order_number=p_number) AND (p_before IS NULL OR r.id<p_before)
   AND (p_id IS NULL OR r.id=p_id)
   AND CASE p_tab WHEN 'not_started' THEN r.purchased_at IS NULL
     WHEN 'purchased' THEN (c.referral_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM jsonb_each(c.purchased) j WHERE (j.value->>'qty')::numeric>coalesce((c.received->>j.key)::numeric,0)))
       OR (r.purchased_at IS NOT NULL AND r.received_at IS NULL)
     WHEN 'delivered' THEN c.received_at IS NOT NULL OR r.received_at IS NOT NULL ELSE true END
  ORDER BY id DESC LIMIT 31
 ), scanned AS MATERIALIZED (
  SELECT * FROM candidates ORDER BY id DESC LIMIT 30
 ), projected AS MATERIALIZED (
  SELECT id,erp_order_handoff_private.procurement_component_panel(ref,p_tab) item FROM scanned
 )
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY id DESC)
    FILTER(WHERE item IS NOT NULL),'[]'::jsonb),
    'cursor',CASE WHEN (SELECT count(*) FROM candidates)>30 THEN (SELECT min(id)::text FROM scanned) END,
    'canPurchase',can_buy,'canReceive',p_mode='warehouse') INTO result FROM projected;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.erp_procurement_component_transition_v1(
 p_member text,p_id bigint,p_action text,p_revision text,p_quantities jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_order_handoff_private.procurement_referrals; c erp_order_handoff_private.procurement_components;
 panel jsonb; st text; j record; item jsonb; amount numeric; bought jsonb;
BEGIN
 IF p_id IS NULL OR p_id<1 OR NOT coalesce(p_revision~'^[a-f0-9]{32}$',false)
   OR p_action IS NULL OR p_action NOT IN ('purchase','receive')
  THEN RAISE EXCEPTION 'Invalid status action.' USING ERRCODE='22023'; END IF;
 IF p_action='purchase' THEN
  IF erp_order_handoff_private.procurement_can_buy(p_member) IS NOT TRUE
   THEN RAISE EXCEPTION 'Procurement edit access required.' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_quantities) IS DISTINCT FROM 'object' OR p_quantities='{}'::jsonb OR length(p_quantities::text)>60000
   THEN RAISE EXCEPTION 'Select the purchased components and quantities.' USING ERRCODE='22023'; END IF;
  LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
  IF erp_order_handoff_private.procurement_can_buy(p_member) IS NOT TRUE
   THEN RAISE EXCEPTION 'Procurement edit access required.' USING ERRCODE='42501'; END IF;
  st:='not_started';
 ELSE
  IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
   THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
  st:='purchased';
 END IF;
 SELECT * INTO r FROM erp_order_handoff_private.procurement_referrals WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','The referral is no longer available.'); END IF;
 panel:=erp_order_handoff_private.procurement_component_panel(r,st);
 IF panel IS NULL OR panel->>'revision' IS DISTINCT FROM p_revision THEN
  RETURN jsonb_build_object('ok',false,'error','Status or quantities changed. Review the updated order before confirming.');
 END IF;
 SELECT * INTO c FROM erp_order_handoff_private.procurement_components WHERE referral_id=p_id;
 IF p_action='purchase' THEN
  bought:=coalesce(c.purchased,'{}'::jsonb);
  FOR j IN SELECT key,value FROM jsonb_each(p_quantities) LOOP
   SELECT i INTO item FROM jsonb_array_elements(panel->'items') i WHERE i->>'id'=j.key;
   IF item IS NULL OR jsonb_typeof(j.value)<>'number' THEN
    RETURN jsonb_build_object('ok',false,'error','Unknown component or invalid quantity.'); END IF;
   amount:=(j.value#>>'{}')::numeric;
   IF amount<=0 OR amount<>(round(amount,6)) OR amount>(item->>'qty')::numeric THEN
    RETURN jsonb_build_object('ok',false,'error','Purchased quantity exceeds the outstanding balance or is invalid.'); END IF;
   bought:=jsonb_set(bought,ARRAY[j.key],item || jsonb_build_object('qty',amount+coalesce((bought->j.key->>'qty')::numeric,0)),true);
  END LOOP;
  INSERT INTO erp_order_handoff_private.procurement_components(referral_id,summary,purchased,purchased_at,purchased_by)
  VALUES(p_id,panel-ARRAY['referralId','state','sentAt','purchasedAt','receivedAt','revision','items'],bought,now(),p_member)
  ON CONFLICT(referral_id) DO UPDATE SET purchased=excluded.purchased,purchased_at=excluded.purchased_at,purchased_by=excluded.purchased_by;
  RETURN jsonb_build_object('ok',true,'state','purchased',
   'hasRemaining',erp_order_handoff_private.procurement_component_panel(r,'not_started') IS NOT NULL);
 ELSE
  IF c.referral_id IS NULL THEN RETURN public.erp_procurement_transition_v1(p_member,p_id,p_action,p_revision); END IF;
  IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
   THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
  UPDATE erp_order_handoff_private.procurement_components SET received=(SELECT jsonb_object_agg(key,value->'qty') FROM jsonb_each(purchased)),
   received_at=now(),received_by=p_member WHERE referral_id=p_id;
  RETURN jsonb_build_object('ok',true,'state','delivered');
 END IF;
END $$;
REVOKE ALL ON FUNCTION erp_order_handoff_private.procurement_component_panel(erp_order_handoff_private.procurement_referrals,text)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_procurement_orders_v3(text,text,text,text,bigint,bigint),
 public.erp_procurement_component_transition_v1(text,bigint,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_procurement_orders_v3(text,text,text,text,bigint,bigint),
 public.erp_procurement_component_transition_v1(text,bigint,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
