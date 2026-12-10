-- Procurement is a shortage inbox, not a purchase order or inventory mutation.
-- Apply after Warehouse partial preparation and v464 notification events.
BEGIN;
LOCK TABLE public.app_pages IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
SELECT 'procurement-orders','Procurement Orders','/next/procurement-orders','Orders',27,true,true,true
WHERE NOT EXISTS (SELECT 1 FROM public.app_pages WHERE page_key='procurement-orders');
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.app_pages WHERE page_key='procurement-orders'
  AND route_path='/next/procurement-orders' AND is_active AND is_assignable AND visible_in_sidebar)
 THEN RAISE EXCEPTION 'Conflicting Procurement Orders page metadata.'; END IF;
 IF to_regprocedure('public.erp_order_handoff_prepare_v1(text,text,text,jsonb)') IS NULL
    OR to_regclass('public.erp_order_supervision_notification_events') IS NULL
 THEN RAISE EXCEPTION 'Install the Warehouse preparation and v464 notification migrations first.'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS erp_order_handoff_private.procurement_referrals (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 order_number text NOT NULL,
 accounts_at timestamptz NOT NULL,
 sent_by text NOT NULL,
 sent_at timestamptz NOT NULL DEFAULT now(),
 quantities jsonb NOT NULL,
 UNIQUE(order_number,accounts_at)
);
REVOKE ALL ON erp_order_handoff_private.procurement_referrals FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_access(p_member text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS (
  SELECT 1 FROM public.app_pages p JOIN public.team_member_page_access a ON a.page_id::text=p.id::text
  JOIN public.team_members m ON m.id::text=a.team_member_id::text
  WHERE p.page_key='procurement-orders' AND p.route_path='/next/procurement-orders'
   AND p.is_active AND p.is_assignable AND a.is_enabled AND m.is_active IS NOT FALSE
   AND lower(btrim(a.access_level::text)) IN ('view','edit','admin') AND m.id::text=p_member)
$$;

-- Keep product identity stable when Operations splits a receipt row after
-- a partial delivery. The accounts approval timestamp remains unchanged by
-- preparations and receipt splits but a replacement approval is distinct.
CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_items(p jsonb)
RETURNS TABLE(k text, name text, code text, url text, qty numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH candidates AS (
  SELECT coalesce(nullif(btrim(i->>'name'),''),'Component') name,
   coalesce(nullif(btrim(r->>'customize_id'),''),'') code,
   coalesce(i->>'url','') url, coalesce(r->>'product_id','') product_id,
   greatest((i->>'requestedQty')::numeric -
     greatest((i->>'preparedQty')::numeric,(i->>'collectedQty')::numeric),0) qty
  FROM jsonb_array_elements(p->'items') i
  JOIN public.orders o ON o.id::text=i->>'id' AND o.order_number::text=p->>'orderNumber'
  CROSS JOIN LATERAL (SELECT to_jsonb(o) r) j
  WHERE (i->>'toPrepareQty')::numeric>0
 )
 SELECT md5(jsonb_build_array(product_id,code,name,url)::text),name,code,url,sum(qty)
 FROM candidates WHERE qty>0 GROUP BY product_id,code,name,url
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_live(p_number text,p_accounts_at timestamptz,p_quantities jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; p jsonb; items jsonb;
BEGIN
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number AND accounts_at=p_accounts_at;
 IF NOT FOUND THEN RETURN NULL; END IF;
 s:=erp_order_handoff_private.source(p_number);
 p:=erp_order_handoff_private.payload(s,h);
 IF erp_order_handoff_private.normal(s->>'type')<>'requestproducts'
    OR p->>'managedPreparation' IS DISTINCT FROM 'true' OR h.document IS DISTINCT FROM s->'document'
    OR NOT coalesce(p->'preparationTabs' ? 'preparing',false)
    OR p->>'state' NOT IN ('preparing','ready','collected') THEN RETURN NULL; END IF;
 SELECT jsonb_agg(jsonb_build_object('id',k,'name',name,'code',code,'url',url,
    'qty',least(qty,(p_quantities->>k)::numeric)) ORDER BY lower(name),k)
 INTO items FROM erp_order_handoff_private.procurement_items(p) WHERE p_quantities ? k;
 IF items IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('orderNumber',p_number,'delivery',p->'delivery','priority',p->'priority','items',items);
END $$;

CREATE OR REPLACE FUNCTION public.erp_procurement_referral_status_v1(p_member text,p_number text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
  THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
 IF NOT coalesce(p_number~'^[1-9][0-9]{0,9}$',false)
  THEN RAISE EXCEPTION 'Invalid order.' USING ERRCODE='22023'; END IF;
 RETURN coalesce((SELECT jsonb_build_object('sentAt',r.sent_at)
 FROM erp_order_handoff_private.handoffs h JOIN erp_order_handoff_private.procurement_referrals r
  USING(order_number,accounts_at) WHERE h.order_number=p_number),'{}'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.erp_procurement_send_shortages_v1(p_member text,p_number text,p_revision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; p jsonb;
  referral erp_order_handoff_private.procurement_referrals;
  quantities jsonb; recipients integer;
BEGIN
 IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
  THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
 IF NOT coalesce(p_number~'^[1-9][0-9]{0,9}$',false) OR NOT coalesce(p_revision~'^[a-f0-9]{32}$',false)
  THEN RAISE EXCEPTION 'Invalid order or revision.' USING ERRCODE='22023'; END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
  THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
 s:=erp_order_handoff_private.source(p_number);
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 p:=erp_order_handoff_private.payload(s,h);
 IF h.order_number IS NULL OR h.document IS DISTINCT FROM s->'document'
    OR erp_order_handoff_private.normal(s->>'type')<>'requestproducts'
    OR p->>'state' NOT IN ('preparing','ready','collected')
    OR p->>'managedPreparation' IS DISTINCT FROM 'true'
    OR NOT coalesce(p->'preparationTabs' ? 'preparing',false)
    OR p->>'revision' IS DISTINCT FROM p_revision THEN
  RETURN jsonb_build_object('ok',false,'error','Order changed or has no shortages. Reopen it before sending.');
 END IF;
 SELECT * INTO referral FROM erp_order_handoff_private.procurement_referrals
   WHERE order_number=p_number AND accounts_at=h.accounts_at;
 IF FOUND THEN RETURN jsonb_build_object('ok',true,'sentAt',referral.sent_at,'alreadySent',true); END IF;
 SELECT jsonb_object_agg(k,qty) INTO quantities FROM erp_order_handoff_private.procurement_items(p);
 IF quantities IS NULL THEN RETURN jsonb_build_object('ok',false,'error','There are no missing quantities to send.'); END IF;

 INSERT INTO erp_order_handoff_private.procurement_referrals(order_number,accounts_at,sent_by,quantities)
 VALUES(p_number,h.accounts_at,p_member,quantities) RETURNING * INTO referral;
 INSERT INTO public.erp_order_supervision_notification_events
  (id,recipient_id,owner_id,order_number,source_row_ids,category,title,body,url,next_attempt_at,email_done)
 SELECT 'procurement:'||referral.id||':'||md5(m.id::text),m.id::text,s->>'ownerId',p_number,ARRAY[]::text[],
   'orders','Warehouse shortages sent to Procurement',
   'ORD-'||p_number||' has missing quantities to review.',
   '/next/procurement-orders?number='||p_number,now(),true
 FROM public.team_members m WHERE erp_order_handoff_private.procurement_access(m.id::text);
 GET DIAGNOSTICS recipients=ROW_COUNT;
 IF recipients=0 THEN
  RAISE EXCEPTION 'Enable Procurement Orders access for at least one active team member before sending.' USING ERRCODE='23514';
 END IF;
 RETURN jsonb_build_object('ok',true,'sentAt',referral.sent_at,'referralId',referral.id::text);
END $$;

-- Validate the recipient and outstanding shortage again before a queued notice
-- is delivered. No email is sent; existing Orders in-app/push preferences apply.
CREATE OR REPLACE FUNCTION public.erp_procurement_notice_current_v1(p_id text,p_lease_token text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS (
  SELECT 1 FROM public.erp_order_supervision_notification_events n
  JOIN erp_order_handoff_private.procurement_referrals r ON r.id::text=split_part(n.id,':',2)
  WHERE n.id=p_id AND n.id LIKE 'procurement:%' AND n.lease_token=p_lease_token AND n.status='processing'
    AND erp_order_handoff_private.procurement_access(n.recipient_id)
    AND erp_order_handoff_private.procurement_live(r.order_number,r.accounts_at,r.quantities) IS NOT NULL)
$$;

-- Immediate delivery may claim only this referral's notices. The existing
-- cron claims any outstanding events (including these) if delivery is delayed.
CREATE OR REPLACE FUNCTION public.erp_procurement_claim_notices_v1(p_referral bigint,p_limit integer)
RETURNS SETOF public.erp_order_supervision_notification_events
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH picked AS (
  SELECT n.id FROM public.erp_order_supervision_notification_events n
  JOIN erp_order_handoff_private.procurement_referrals r ON r.id=p_referral AND n.order_number=r.order_number
  WHERE n.id LIKE 'procurement:'||r.id::text||':%'
    AND ((n.status='pending' AND n.next_attempt_at<=now())
        OR (n.status='processing' AND n.lease_until<=now()))
  ORDER BY n.created_at,n.id LIMIT greatest(1,least(20,coalesce(p_limit,12))) FOR UPDATE OF n SKIP LOCKED
 )
 UPDATE public.erp_order_supervision_notification_events n SET status='processing',attempts=n.attempts+1,
  lease_token=md5(random()::text||clock_timestamp()::text||n.id),lease_until=now()+interval '5 minutes'
 FROM picked WHERE n.id=picked.id RETURNING n.*
$$;

CREATE OR REPLACE FUNCTION public.erp_procurement_orders_v1(p_member text,p_number text DEFAULT NULL,p_before bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE outbox jsonb;
BEGIN
 IF erp_order_handoff_private.procurement_access(p_member) IS NOT TRUE
  THEN RAISE EXCEPTION 'Procurement Orders access required.' USING ERRCODE='42501'; END IF;
 IF (p_number IS NOT NULL AND p_number!~'^[1-9][0-9]{0,9}$') OR (p_before IS NOT NULL AND p_before<1)
  THEN RAISE EXCEPTION 'Invalid order filter.' USING ERRCODE='22023'; END IF;
 WITH candidates AS MATERIALIZED (
  SELECT r.* FROM erp_order_handoff_private.procurement_referrals r
   WHERE (p_number IS NULL OR r.order_number=p_number) AND (p_before IS NULL OR r.id<p_before)
   ORDER BY id DESC LIMIT 31
 ), scanned AS MATERIALIZED (
  SELECT * FROM candidates ORDER BY id DESC LIMIT 30
 ), active AS MATERIALIZED (
  SELECT id,sent_at,erp_order_handoff_private.procurement_live(order_number,accounts_at,quantities) item FROM scanned
 )
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item||jsonb_build_object('sentAt',sent_at) ORDER BY id DESC)
     FILTER(WHERE item IS NOT NULL),'[]'::jsonb),
   'cursor',CASE WHEN (SELECT count(*) FROM candidates)>30 THEN (SELECT min(id)::text FROM scanned) END)
 INTO outbox FROM active;
 RETURN outbox;
END $$;

REVOKE ALL ON FUNCTION public.erp_procurement_referral_status_v1(text,text),
 public.erp_procurement_send_shortages_v1(text,text,text),public.erp_procurement_notice_current_v1(text,text),
 public.erp_procurement_claim_notices_v1(bigint,integer),public.erp_procurement_orders_v1(text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_procurement_referral_status_v1(text,text),
 public.erp_procurement_send_shortages_v1(text,text,text),public.erp_procurement_notice_current_v1(text,text),
 public.erp_procurement_claim_notices_v1(bigint,integer),public.erp_procurement_orders_v1(text,text,bigint) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
