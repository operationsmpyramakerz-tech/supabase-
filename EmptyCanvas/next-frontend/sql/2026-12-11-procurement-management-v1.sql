-- Procurement-only controls; do not change original orders, stock, or receipts.
BEGIN;
ALTER TABLE erp_order_handoff_private.procurement_referrals
 ADD COLUMN IF NOT EXISTS archived_at timestamptz,
 ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
 ADD COLUMN IF NOT EXISTS management_version bigint NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS original_quantities jsonb;
ALTER TABLE erp_order_handoff_private.procurement_referrals
 DROP CONSTRAINT IF EXISTS procurement_referrals_order_number_accounts_at_key;
CREATE UNIQUE INDEX IF NOT EXISTS procurement_referrals_active_approval_uq
 ON erp_order_handoff_private.procurement_referrals(order_number,accounts_at) WHERE deleted_at IS NULL;
ALTER TABLE erp_order_handoff_private.procurement_history DROP CONSTRAINT IF EXISTS procurement_history_action_check;
ALTER TABLE erp_order_handoff_private.procurement_history ADD CONSTRAINT procurement_history_action_check
 CHECK(action IN ('procurement_purchased','procurement_received','procurement_edited','procurement_deleted','procurement_archived','procurement_restored'));


CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_feature_allowed(p_member text,p_action text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH settings AS (
  SELECT g.permission_key, g.is_allowed AND g.data_scope='all' AS allowed
  FROM public.erp_member_feature_profiles p
  JOIN public.erp_member_feature_grants g USING(team_member_id)
  WHERE p.enabled IS TRUE AND p.team_member_id=p_member
    AND g.permission_key IN ('orders.procurement.view','orders.procurement.view_details','orders.procurement.'||p_action)
 )
 SELECT CASE
  WHEN p_action IS NULL OR p_action NOT IN ('view','view_details','mark_purchased','export','history','view_creator','edit','delete','archive') THEN false
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE permission_key='orders.procurement.view') THEN p_action NOT IN ('edit','delete','archive')
  ELSE EXISTS (SELECT 1 FROM settings WHERE permission_key='orders.procurement.view' AND allowed)
   AND EXISTS (SELECT 1 FROM settings WHERE permission_key='orders.procurement.'||p_action AND allowed)
   AND (p_action='view' OR EXISTS (SELECT 1 FROM settings WHERE permission_key='orders.procurement.view_details' AND allowed))
 END
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_payload(p_ref erp_order_handoff_private.procurement_referrals)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE snapshot jsonb; st text;
BEGIN
 IF p_ref.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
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

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_component_panel(
 r erp_order_handoff_private.procurement_referrals, p_tab text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE c erp_order_handoff_private.procurement_components; base jsonb; items jsonb; st text:=p_tab;
BEGIN
 IF r.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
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

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_manage_allowed(p_member text,p_action text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT p_action IN ('edit','delete','archive')
  AND erp_order_handoff_private.procurement_access(p_member)
  AND erp_order_handoff_private.procurement_feature_allowed(p_member,p_action)
  AND EXISTS (
   SELECT 1 FROM public.app_pages p JOIN public.team_member_page_access a ON a.page_id::text=p.id::text
   WHERE p.page_key='procurement-orders' AND p.route_path='/next/procurement-orders'
    AND p.is_active AND p.is_assignable AND a.is_enabled AND a.team_member_id::text=p_member
    AND lower(btrim(a.access_level::text)) IN ('edit','admin')
  )
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_edit_limits(r erp_order_handoff_private.procurement_referrals)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_object_agg(i->>'id',i->'qty'),'{}'::jsonb)
 FROM jsonb_array_elements(erp_order_handoff_private.procurement_live(
   r.order_number,r.accounts_at,coalesce(r.original_quantities,r.quantities))->'items') i
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_untouched(r erp_order_handoff_private.procurement_referrals)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT r.purchased_at IS NULL AND r.received_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM erp_order_handoff_private.procurement_components c WHERE c.referral_id=r.id)
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_can_archive(r erp_order_handoff_private.procurement_referrals)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT erp_order_handoff_private.procurement_component_panel(r,'delivered') IS NOT NULL
  AND erp_order_handoff_private.procurement_component_panel(r,'not_started') IS NULL
  AND erp_order_handoff_private.procurement_component_panel(r,'purchased') IS NULL
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_manage_revision(
 r erp_order_handoff_private.procurement_referrals,p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT md5(jsonb_build_array(r.id,r.management_version,p->>'revision')::text)
$$;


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
 IF p_tab IS NULL OR p_tab NOT IN ('not_started','purchased','delivered','archive','any')
  OR (p_tab='any' AND (p_number IS NULL OR p_id IS NOT NULL))
  OR (p_number IS NOT NULL AND p_number!~'^[1-9][0-9]{0,9}$') OR (p_before IS NOT NULL AND p_before<1)
  OR (p_id IS NOT NULL AND p_id<1)
  THEN RAISE EXCEPTION 'Invalid order filter.' USING ERRCODE='22023'; END IF;
 WITH candidates AS MATERIALIZED (
  SELECT r.id,r AS ref FROM erp_order_handoff_private.procurement_referrals r
  LEFT JOIN erp_order_handoff_private.procurement_components c ON c.referral_id=r.id
  WHERE (p_number IS NULL OR r.order_number=p_number) AND (p_before IS NULL OR r.id<p_before)
   AND (p_id IS NULL OR r.id=p_id) AND r.deleted_at IS NULL
   AND CASE WHEN p_tab='archive' THEN r.archived_at IS NOT NULL
     WHEN p_tab='any' THEN true ELSE r.archived_at IS NULL END
   AND CASE p_tab WHEN 'not_started' THEN r.purchased_at IS NULL
     WHEN 'purchased' THEN (c.referral_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM jsonb_each(c.purchased) j WHERE (j.value->>'qty')::numeric>coalesce((c.received->>j.key)::numeric,0)))
       OR (c.referral_id IS NULL AND r.purchased_at IS NOT NULL AND r.received_at IS NULL)
     WHEN 'delivered' THEN c.received_at IS NOT NULL OR r.received_at IS NOT NULL ELSE true END
  ORDER BY id DESC LIMIT 31
 ), scanned AS MATERIALIZED (
  SELECT * FROM candidates ORDER BY id DESC LIMIT 30
 ), projected AS MATERIALIZED (
  SELECT id, CASE WHEN p IS NULL THEN NULL ELSE p || jsonb_build_object(
    'archived',(ref).archived_at IS NOT NULL,
    'manageRevision',erp_order_handoff_private.procurement_manage_revision(ref,p),
    'canEdit',p->>'state'='not_started' AND erp_order_handoff_private.procurement_untouched(ref),
    'canDelete',p->>'state'='not_started' AND erp_order_handoff_private.procurement_untouched(ref),
    'canArchive',p->>'state'='delivered' AND (ref).archived_at IS NULL AND erp_order_handoff_private.procurement_can_archive(ref),
    'editLimits',CASE WHEN p_mode='procurement' AND p->>'state'='not_started'
      AND erp_order_handoff_private.procurement_untouched(ref)
      AND erp_order_handoff_private.procurement_manage_allowed(p_member,'edit')
      THEN erp_order_handoff_private.procurement_edit_limits(ref) ELSE '{}'::jsonb END
   ) END item
  FROM scanned
  CROSS JOIN LATERAL (SELECT erp_order_handoff_private.procurement_component_panel(ref,
     CASE WHEN p_tab='archive' OR (ref).archived_at IS NOT NULL THEN 'delivered' ELSE p_tab END) p) panel
 )
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY id DESC)
    FILTER(WHERE item IS NOT NULL),'[]'::jsonb),
    'cursor',CASE WHEN (SELECT count(*) FROM candidates)>30 THEN (SELECT min(id)::text FROM scanned) END,
    'canPurchase',can_buy,'canReceive',p_mode='warehouse') INTO result FROM projected;
 RETURN result;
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
   WHERE order_number=p_number AND accounts_at=h.accounts_at AND deleted_at IS NULL;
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

CREATE OR REPLACE FUNCTION public.erp_procurement_referral_status_v1(p_member text,p_number text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
  THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
 IF NOT coalesce(p_number~'^[1-9][0-9]{0,9}$',false)
  THEN RAISE EXCEPTION 'Invalid order.' USING ERRCODE='22023'; END IF;
 RETURN coalesce((SELECT jsonb_build_object('sentAt',r.sent_at)
 FROM erp_order_handoff_private.handoffs h JOIN erp_order_handoff_private.procurement_referrals r
  USING(order_number,accounts_at) WHERE h.order_number=p_number AND r.deleted_at IS NULL),'{}'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.erp_procurement_notice_current_v1(p_id text,p_lease_token text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS (
  SELECT 1 FROM public.erp_order_supervision_notification_events n
  JOIN erp_order_handoff_private.procurement_referrals r ON r.id::text=split_part(n.id,':',2)
  WHERE n.id=p_id AND n.id LIKE 'procurement:%' AND n.lease_token=p_lease_token AND n.status='processing'
    AND r.deleted_at IS NULL AND r.archived_at IS NULL
    AND erp_order_handoff_private.procurement_access(n.recipient_id)
    AND erp_order_handoff_private.procurement_live(r.order_number,r.accounts_at,r.quantities) IS NOT NULL)
$$;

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
 WHERE h.order_number=p_number AND r.deleted_at IS NULL AND r.archived_at IS NULL FOR UPDATE OF r;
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
 SELECT * INTO r FROM erp_order_handoff_private.procurement_referrals WHERE id=p_id AND deleted_at IS NULL AND archived_at IS NULL FOR UPDATE;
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
 SELECT * INTO ref FROM erp_order_handoff_private.procurement_referrals WHERE id=p_id AND deleted_at IS NULL AND archived_at IS NULL FOR UPDATE;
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

CREATE OR REPLACE FUNCTION public.erp_procurement_history_v1(p_member text,p_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_order_handoff_private.procurement_referrals;
BEGIN
 IF erp_order_handoff_private.procurement_access(p_member) IS NOT TRUE
    OR erp_order_handoff_private.procurement_feature_allowed(p_member,'history') IS NOT TRUE
 THEN RAISE EXCEPTION 'Procurement Orders access required.' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM erp_order_handoff_private.procurement_referrals WHERE id=p_id AND deleted_at IS NULL;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('events',jsonb_build_array(jsonb_build_object('id','referral','action','procurement_referred',
   'actor',erp_order_handoff_private.procurement_actor(r.sent_by),'at',r.sent_at)) ||
   coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id::text,'action',e.action,'actor',e.actor,'at',e.at)
      ORDER BY e.at,e.id) FROM erp_order_handoff_private.procurement_history e WHERE e.referral_id=r.id),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.erp_order_handoff_creator_v1(
 p_member text,p_mode text,p_number text,p_referral bigint,p_tab text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE visible jsonb; doc jsonb; r erp_order_handoff_private.procurement_referrals; owner_id text;
BEGIN
 IF p_mode IN ('accounts','warehouse') AND p_referral IS NULL THEN
  visible:=public.erp_order_handoff_exact_v1(p_member,p_mode,p_number);
  IF visible->'orders'->0->>'orderNumber' IS DISTINCT FROM p_number OR p_number IS NULL THEN RETURN NULL; END IF;
  RETURN erp_order_handoff_private.source(p_number)->>'ownerId';
 ELSIF p_mode IN ('procurement','receiving') AND p_number IS NULL AND p_referral IS NOT NULL
   AND p_tab IN ('not_started','purchased','delivered') THEN
  IF p_mode='procurement' AND erp_order_handoff_private.procurement_feature_allowed(p_member,'view_creator') IS NOT TRUE
   THEN RAISE EXCEPTION 'Procurement creator access required.' USING ERRCODE='42501'; END IF;
  visible:=public.erp_procurement_orders_v3(p_member,CASE WHEN p_mode='receiving' THEN 'warehouse' ELSE 'procurement' END,
    p_tab,NULL,NULL,p_referral);
  IF p_mode='procurement' AND p_tab='delivered' AND visible->'orders'->0 IS NULL THEN
    visible:=public.erp_procurement_orders_v3(p_member,'procurement','archive',NULL,NULL,p_referral);
  END IF;
  IF visible->'orders'->0->>'referralId' IS DISTINCT FROM p_referral::text THEN RETURN NULL; END IF;
  SELECT * INTO r FROM erp_order_handoff_private.procurement_referrals WHERE id=p_referral;
  SELECT e.document INTO doc FROM erp_order_handoff_private.events e
   WHERE e.order_number=r.order_number AND e.at=r.accounts_at AND e.event_type='accounts_approved' ORDER BY e.id DESC LIMIT 1;
  IF doc IS NULL THEN
   SELECT h.document INTO doc FROM erp_order_handoff_private.handoffs h
    WHERE h.order_number=r.order_number AND h.accounts_at=r.accounts_at;
  END IF;
  -- Multiple owners or missing IDs must not resolve to a similarly named person.
  SELECT min(bound.id) INTO owner_id FROM jsonb_array_elements(doc) j
   CROSS JOIN LATERAL (SELECT coalesce(nullif(btrim(j->>'team_member_id'),''),nullif(btrim(j->>'legacy_owner_id'),'')) id) bound
   WHERE j->>'archived'='false' AND j->>'applicable'='true'
   HAVING count(DISTINCT bound.id)=1 AND count(bound.id)=count(*);
  RETURN owner_id;
 END IF;
 RETURN NULL;
END $$;

DO $migration$
BEGIN
 IF to_regprocedure('public.erp_current_order_stages_v1(text[])') IS NOT NULL THEN
  EXECUTE $definition$
CREATE OR REPLACE FUNCTION public.erp_current_order_stages_v1(p_numbers text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH requested AS MATERIALIZED (
  SELECT DISTINCT n FROM unnest(p_numbers) n
  WHERE cardinality(p_numbers)<=100 AND n~'^[1-9][0-9]{0,9}$'
 ), scoped AS MATERIALIZED (
  SELECT n, s, h, erp_order_handoff_private.state(s,h) state,
    erp_order_handoff_private.withdrawal_state(s) withdrawal
  FROM requested CROSS JOIN LATERAL erp_order_handoff_private.source(n) s
  LEFT JOIN erp_order_handoff_private.handoffs h ON h.order_number=n
 ), stage AS (
  SELECT n, CASE
    WHEN withdrawal->>'state'='withdrawal_received'
      AND EXISTS (SELECT 1 FROM jsonb_each_text(withdrawal->'readyById') q WHERE q.value::numeric>0)
      THEN 'withdrawal_pickup'
    ELSE coalesce(withdrawal->>'state',state) END state,
  CASE WHEN state IN ('preparing','ready') AND s->>'type' IS NOT NULL
    AND erp_order_handoff_private.normal(s->>'type')='requestproducts'
    THEN (SELECT CASE
       WHEN erp_order_handoff_private.procurement_component_panel(r,'not_started') IS NOT NULL THEN 'waiting'
       WHEN EXISTS (
         SELECT 1 FROM jsonb_array_elements(erp_order_handoff_private.procurement_live(r.order_number,r.accounts_at,r.quantities)->'items') live
         JOIN LATERAL jsonb_array_elements(erp_order_handoff_private.procurement_component_panel(r,'purchased')->'items') purchased
           ON purchased->>'id'=live->>'id'
       ) THEN 'incoming'
     END
     FROM erp_order_handoff_private.procurement_referrals r
     WHERE r.order_number=n AND r.accounts_at=(h).accounts_at AND r.deleted_at IS NULL AND r.archived_at IS NULL
     ORDER BY r.id DESC LIMIT 1)
  END procurement
  FROM scoped
 )
 SELECT coalesce(jsonb_object_agg(n,jsonb_strip_nulls(jsonb_build_object('state',state,'procurement',procurement))),'{}'::jsonb)
 FROM stage
$$;
  $definition$;
 END IF;
END $migration$;


CREATE OR REPLACE FUNCTION public.erp_procurement_manage_v1(
 p_member text,p_id bigint,p_action text,p_revision text,p_quantities jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_order_handoff_private.procurement_referrals; panel jsonb; live jsonb; j record;
 next_quantities jsonb; current_qty numeric; next_qty numeric; action_key text; event_key text;
BEGIN
 IF p_id IS NULL OR p_id<1 OR p_action IS NULL OR p_action NOT IN ('edit','delete','archive','restore')
  OR NOT coalesce(p_revision~'^[a-f0-9]{32}$',false) THEN
  RAISE EXCEPTION 'Invalid Procurement action.' USING ERRCODE='22023';
 END IF;
 action_key:=CASE WHEN p_action='restore' THEN 'archive' ELSE p_action END;
 IF erp_order_handoff_private.procurement_manage_allowed(p_member,action_key) IS NOT TRUE
  THEN RAISE EXCEPTION 'Procurement permission required.' USING ERRCODE='42501'; END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO r FROM erp_order_handoff_private.procurement_referrals WHERE id=p_id AND deleted_at IS NULL FOR UPDATE;
 IF erp_order_handoff_private.procurement_manage_allowed(p_member,action_key) IS NOT TRUE
  THEN RAISE EXCEPTION 'Procurement permission required.' USING ERRCODE='42501'; END IF;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','This referral no longer exists.'); END IF;
 panel:=erp_order_handoff_private.procurement_component_panel(r,
   CASE WHEN p_action IN ('edit','delete') THEN 'not_started' ELSE 'delivered' END);
 IF panel IS NULL OR p_revision IS DISTINCT FROM erp_order_handoff_private.procurement_manage_revision(r,panel)
  THEN RETURN jsonb_build_object('ok',false,'error','This referral changed. Reopen it.'); END IF;
 IF p_action IN ('edit','delete') THEN
  IF r.archived_at IS NOT NULL OR erp_order_handoff_private.procurement_untouched(r) IS NOT TRUE THEN
   RETURN jsonb_build_object('ok',false,'error','Only referrals with no recorded purchases can be edited or deleted.'); END IF;
  IF p_action='delete' THEN
   UPDATE erp_order_handoff_private.procurement_referrals SET deleted_at=now(),management_version=management_version+1 WHERE id=r.id;
   event_key:='procurement_deleted';
  ELSE
   IF jsonb_typeof(p_quantities) IS DISTINCT FROM 'object' OR p_quantities='{}'::jsonb
    OR length(p_quantities::text)>60000 THEN RAISE EXCEPTION 'Enter valid quantities.' USING ERRCODE='22023'; END IF;
   live:=erp_order_handoff_private.procurement_edit_limits(r);
   next_quantities:=r.quantities;
   FOR j IN SELECT key,value FROM jsonb_each(p_quantities) LOOP
    IF j.key !~ '^[a-f0-9]{32}$' OR jsonb_typeof(j.value) IS DISTINCT FROM 'number'
      OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(panel->'items') i WHERE i->>'id'=j.key)
      OR NOT live ? j.key THEN RAISE EXCEPTION 'Unknown component or quantity.' USING ERRCODE='22023'; END IF;
    next_qty:=(j.value#>>'{}')::numeric;
    IF next_qty<=0 OR next_qty<>round(next_qty,6) OR next_qty>1000000000 OR next_qty>(live->>j.key)::numeric
      THEN RAISE EXCEPTION 'Enter a positive quantity within the current approved shortage.' USING ERRCODE='22023'; END IF;
    SELECT (i->>'qty')::numeric INTO current_qty FROM jsonb_array_elements(panel->'items') i WHERE i->>'id'=j.key;
    IF next_qty IS DISTINCT FROM current_qty THEN
      next_quantities:=jsonb_set(next_quantities,ARRAY[j.key],j.value,true);
    END IF;
   END LOOP;
   IF next_quantities=r.quantities THEN RETURN jsonb_build_object('ok',false,'error','No quantities changed.'); END IF;
   UPDATE erp_order_handoff_private.procurement_referrals SET original_quantities=coalesce(original_quantities,quantities),
     quantities=next_quantities,management_version=management_version+1 WHERE id=r.id;
   event_key:='procurement_edited';
  END IF;
 ELSIF p_action='archive' THEN
  IF r.archived_at IS NOT NULL OR erp_order_handoff_private.procurement_can_archive(r) IS NOT TRUE
    THEN RETURN jsonb_build_object('ok',false,'error','Only fully received referrals can be archived.'); END IF;
  UPDATE erp_order_handoff_private.procurement_referrals SET archived_at=now(),management_version=management_version+1 WHERE id=r.id;
  event_key:='procurement_archived';
 ELSE
  IF r.archived_at IS NULL THEN RETURN jsonb_build_object('ok',false,'error','This referral is not archived.'); END IF;
  UPDATE erp_order_handoff_private.procurement_referrals SET archived_at=NULL,management_version=management_version+1 WHERE id=r.id;
  event_key:='procurement_restored';
 END IF;
 INSERT INTO erp_order_handoff_private.procurement_history(referral_id,action,actor,at)
 VALUES(r.id,event_key,erp_order_handoff_private.procurement_actor(p_member),now());
 RETURN jsonb_build_object('ok',true,'action',p_action);
END $$;


REVOKE ALL ON FUNCTION erp_order_handoff_private.procurement_manage_allowed(text,text),
 erp_order_handoff_private.procurement_edit_limits(erp_order_handoff_private.procurement_referrals),
 erp_order_handoff_private.procurement_untouched(erp_order_handoff_private.procurement_referrals),
 erp_order_handoff_private.procurement_can_archive(erp_order_handoff_private.procurement_referrals),
 erp_order_handoff_private.procurement_manage_revision(erp_order_handoff_private.procurement_referrals,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_procurement_manage_v1(text,bigint,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_procurement_manage_v1(text,bigint,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
