-- Warehouse's existing quantity confirmation is also the receipt of matching
-- recorded purchases. Apply after the Procurement partial purchase/history updates.
BEGIN;
CREATE OR REPLACE FUNCTION public.erp_order_handoff_prepare_with_procurement_v1(
 p_member text,p_number text,p_revision text,p_quantities jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb; ref erp_order_handoff_private.procurement_referrals;
 c erp_order_handoff_private.procurement_components; selected jsonb; bought jsonb;
 receipt_map jsonb; increment numeric; received_count integer:=0; line record;
BEGIN
 -- The existing function authorizes, checks the review revision and every
 -- quantity, and locks orders until both steps in this transaction commit.
 result:=public.erp_order_handoff_prepare_v1(p_member,p_number,p_revision,p_quantities);
 IF result->>'ok' IS DISTINCT FROM 'true'
   OR erp_order_handoff_private.normal(result->'order'->>'type')<>'requestproducts' THEN RETURN result; END IF;
 SELECT r.* INTO ref FROM erp_order_handoff_private.handoffs h
 JOIN erp_order_handoff_private.procurement_referrals r USING(order_number,accounts_at)
 WHERE h.order_number=p_number FOR UPDATE OF r;
 IF NOT FOUND OR ref.received_at IS NOT NULL THEN RETURN result; END IF;
 SELECT * INTO c FROM erp_order_handoff_private.procurement_components WHERE referral_id=ref.id;
 IF c.referral_id IS NULL AND (ref.purchased_at IS NULL OR ref.purchased_snapshot IS NULL) THEN RETURN result; END IF;

 -- Use the same stable fingerprint as the referral: a split order row is
 -- still the same component, and equal names alone cannot match.
 SELECT coalesce(jsonb_object_agg(k,qty),'{}'::jsonb) INTO selected FROM (
  SELECT md5(jsonb_build_array(coalesce(j->>'product_id',''),coalesce(btrim(j->>'customize_id'),''),
    coalesce(nullif(btrim(j->>'product_name'),''),'Component'),coalesce(j->>'product_url',''))::text) k,
    sum((q.value#>>'{}')::numeric) qty
  FROM jsonb_each(p_quantities) q
  JOIN public.orders o ON o.id::text=q.key AND o.order_number::text=p_number
  CROSS JOIN LATERAL (SELECT to_jsonb(o) j) d
  GROUP BY 1
 ) matched;

 IF c.referral_id IS NOT NULL THEN
  bought:=c.purchased;
  receipt_map:=c.received;
 ELSE
  SELECT coalesce(jsonb_object_agg(i->>'id',i),'{}'::jsonb) INTO bought
  FROM jsonb_array_elements(ref.purchased_snapshot->'items') i;
  receipt_map:='{}'::jsonb;
 END IF;
 FOR line IN SELECT key,value FROM jsonb_each(bought) WHERE selected ? key LOOP
  increment:=least((selected->>line.key)::numeric,
    (line.value->>'qty')::numeric-coalesce((receipt_map->>line.key)::numeric,0));
  IF increment>0 THEN
   receipt_map:=jsonb_set(receipt_map,ARRAY[line.key],to_jsonb(coalesce((receipt_map->>line.key)::numeric,0)+increment),true);
   received_count:=received_count+1;
  END IF;
 END LOOP;
 IF received_count=0 THEN RETURN result; END IF;

 IF c.referral_id IS NULL THEN
  -- Lazily bring a pre-partial-purchase snapshot onto the same ledger.
  INSERT INTO erp_order_handoff_private.procurement_components(referral_id,summary,purchased,received,purchased_at,purchased_by,received_at,received_by)
  VALUES(ref.id,ref.purchased_snapshot-'items',bought,receipt_map,ref.purchased_at,ref.purchased_by,now(),p_member);
 ELSE
  UPDATE erp_order_handoff_private.procurement_components
  SET received=receipt_map, received_at=now(),received_by=p_member WHERE referral_id=ref.id;
 END IF;
 RETURN result || jsonb_build_object('procurementReceived',true);
END $$;
REVOKE ALL ON FUNCTION public.erp_order_handoff_prepare_with_procurement_v1(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_prepare_with_procurement_v1(text,text,text,jsonb) TO service_role;

-- Exclude fully received legacy purchases even when their original snapshot remains.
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
       OR (c.referral_id IS NULL AND r.purchased_at IS NOT NULL AND r.received_at IS NULL)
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

CREATE OR REPLACE FUNCTION erp_order_handoff_private.log_procurement_history()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ref bigint; previous jsonb;
BEGIN
 IF TG_TABLE_NAME='procurement_referrals' THEN ref:=NEW.id; ELSE ref:=NEW.referral_id; END IF;
 IF TG_OP='UPDATE' THEN previous:=to_jsonb(OLD); END IF;
 -- Quantity changes distinguish batches even within one transaction.
 IF NEW.purchased_at IS NOT NULL AND (to_jsonb(NEW)->'purchased' IS DISTINCT FROM previous->'purchased'
   OR NEW.purchased_at IS DISTINCT FROM (previous->>'purchased_at')::timestamptz)
   AND NOT (TG_OP='INSERT' AND TG_TABLE_NAME='procurement_components' AND EXISTS (
      SELECT 1 FROM erp_order_handoff_private.procurement_history h
      WHERE h.referral_id=ref AND h.action='procurement_purchased' AND h.at=NEW.purchased_at
   )) THEN
  INSERT INTO erp_order_handoff_private.procurement_history(referral_id,action,actor,at)
  VALUES(ref,'procurement_purchased',erp_order_handoff_private.procurement_actor(NEW.purchased_by),NEW.purchased_at);
 END IF;
 IF NEW.received_at IS NOT NULL AND (to_jsonb(NEW)->'received' IS DISTINCT FROM previous->'received'
   OR NEW.received_at IS DISTINCT FROM (previous->>'received_at')::timestamptz) THEN
  INSERT INTO erp_order_handoff_private.procurement_history(referral_id,action,actor,at)
  VALUES(ref,'procurement_received',erp_order_handoff_private.procurement_actor(NEW.received_by),NEW.received_at);
 END IF;
 RETURN NULL;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
