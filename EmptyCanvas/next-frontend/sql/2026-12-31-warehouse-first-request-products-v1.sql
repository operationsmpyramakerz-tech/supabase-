-- Request Products: classify physically available quantities before financial approval.
-- Only new review approvals / changed uncollected revisions enter this route.
-- Existing approved/picked/delivered requests and all other order types keep their workflow.
BEGIN;
LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF to_regprocedure('public.erp_accounts_order_sign_v1(text,text,text,text,boolean)') IS NULL
 OR to_regprocedure('public.erp_order_handoff_prepare_with_procurement_v1(text,text,text,jsonb)') IS NULL
 OR to_regprocedure('public.erp_order_page_visible_records_v1(text,text,text[],text[])') IS NULL
 OR to_regprocedure('public.erp_order_handoff_page_v2(text,text,text,text,bigint)') IS NULL
 OR to_regclass('erp_order_handoff_private.withdrawal_returns') IS NULL
 OR to_regclass('erp_order_handoff_private.procurement_components') IS NULL
 THEN RAISE EXCEPTION 'Install current Accounts, Warehouse, Procurement, Withdrawal and member visibility migrations first.'; END IF;
END $$;
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.warehouse_cycle_legacy(
 order_number text PRIMARY KEY, document jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.warehouse_cycle_install(
 singleton boolean PRIMARY KEY CHECK(singleton));
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.warehouse_assessments(
 order_number text PRIMARY KEY, document jsonb NOT NULL, ready jsonb NOT NULL,
 actor_id text NOT NULL, actor_name text NOT NULL, assessed_at timestamptz NOT NULL,
 approved_at timestamptz);
REVOKE ALL ON erp_order_handoff_private.warehouse_cycle_legacy,
 erp_order_handoff_private.warehouse_cycle_install,erp_order_handoff_private.warehouse_assessments
 FROM PUBLIC,anon,authenticated,service_role;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM erp_order_handoff_private.warehouse_cycle_install) THEN
   INSERT INTO erp_order_handoff_private.warehouse_cycle_legacy
   SELECT n,s->'document' FROM (
     SELECT DISTINCT order_number::text n FROM public.orders o
     WHERE order_number::text~'^[1-9][0-9]{0,9}$'
       AND erp_order_handoff_private.normal(o.order_type::text)='requestproducts'
       AND erp_order_handoff_private.normal(o.sv_approval::text)='approved'
       AND NOT erp_order_handoff_private.progressed(to_jsonb(o))
       AND NOT erp_order_handoff_private.archived(to_jsonb(o))
   ) q CROSS JOIN LATERAL erp_order_handoff_private.source(n) s
     LEFT JOIN erp_order_handoff_private.handoffs h ON h.order_number=n
   WHERE erp_order_handoff_private.state(s,h)='pending_accounts';
   INSERT INTO erp_order_handoff_private.warehouse_cycle_install VALUES(true);
 END IF;
END $$;
ALTER TABLE erp_order_handoff_private.events DROP CONSTRAINT IF EXISTS events_event_type_check;
ALTER TABLE erp_order_handoff_private.events ADD CONSTRAINT events_event_type_check
 CHECK(event_type IN ('accounts_approved','warehouse_ready','warehouse_assessed','collected','invalidated'));
CREATE OR REPLACE FUNCTION erp_order_handoff_private.state(s jsonb,h erp_order_handoff_private.handoffs)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE
  WHEN w.info IS NOT NULL THEN w.info->>'state'
  WHEN h.prepared IS NOT NULL THEN CASE
    WHEN (s->>'applicable')::boolean IS NOT TRUE OR (s->>'active')::int=0 THEN 'not_applicable'
    WHEN (s->>'valid')::boolean IS NOT TRUE OR (s->>'approved')::boolean IS NOT TRUE
      OR h.document IS DISTINCT FROM s->'document' THEN 'invalid'
    WHEN erp_order_handoff_private.preparation_tabs(erp_order_handoff_private.balances(s,h)) ? 'ready' THEN 'ready'
    WHEN erp_order_handoff_private.preparation_tabs(erp_order_handoff_private.balances(s,h)) ? 'preparing' THEN 'preparing'
    ELSE 'collected' END
  WHEN (s->>'applicable')::boolean IS NOT TRUE THEN 'not_applicable'
  WHEN (s->>'active')::int=0 THEN 'not_applicable'
  WHEN (s->>'progressed')::boolean THEN CASE WHEN h.collected_at IS NOT NULL THEN 'collected' ELSE 'legacy' END
  WHEN (s->>'valid')::boolean IS NOT TRUE THEN 'invalid'
  WHEN (s->>'approved')::boolean IS NOT TRUE THEN 'review_pending'
  WHEN h.order_number IS NULL OR h.document<>s->'document' OR h.collected_at IS NOT NULL THEN
    CASE WHEN erp_order_handoff_private.normal(s->>'type')='requestproducts'
      AND NOT EXISTS(SELECT 1 FROM erp_order_handoff_private.warehouse_cycle_legacy l
        WHERE l.order_number=s->>'orderNumber' AND l.document=s->'document')
      AND NOT EXISTS(SELECT 1 FROM erp_order_handoff_private.warehouse_assessments a
        WHERE a.order_number=s->>'orderNumber' AND a.document=s->'document' AND a.approved_at IS NULL)
      THEN 'warehouse_review' ELSE 'pending_accounts' END
  WHEN h.warehouse_at IS NULL THEN 'preparing'
  ELSE 'ready' END
 FROM (SELECT erp_order_handoff_private.withdrawal_state(s) info) w
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.payload(s jsonb,h erp_order_handoff_private.handoffs)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (CASE WHEN w.info IS NOT NULL THEN
 (s-'document'-'applicable'-'valid'-'approved'-'progressed'-'active'-'ownerId') || (w.info-'readyById')
 ELSE (s-'document'-'applicable'-'valid'-'approved'-'progressed'-'active'-'ownerId') ||
 jsonb_build_object('state',erp_order_handoff_private.state(s,h),'revision',md5((s->'document')::text),
 'accountsBy',h.accounts_name,'accountsAt',h.accounts_at,'warehouseBy',h.warehouse_name,
 'warehouseAt',h.warehouse_at,'collectedAt',h.collected_at) ||
 CASE WHEN h.prepared IS NOT NULL OR (h.order_number IS NOT NULL AND h.warehouse_at IS NULL
   AND erp_order_handoff_private.state(s,h)='preparing') THEN
   jsonb_build_object('managedPreparation',true,
     'items',erp_order_handoff_private.balances(s,h),
     'preparationTabs',erp_order_handoff_private.preparation_tabs(erp_order_handoff_private.balances(s,h)),
     'revision',CASE WHEN h.prepared IS NULL THEN md5((s->'document')::text)
        ELSE md5((s->'document')::text||h.prepared::text||erp_order_handoff_private.balances(s,h)::text) END)
 ELSE '{}'::jsonb END END) ||
 CASE WHEN a.order_number IS NOT NULL AND (a.approved_at IS NULL OR a.approved_at=h.accounts_at) THEN
   jsonb_build_object('availabilityReviewed',true,'availabilityBy',a.actor_name,'availabilityAt',a.assessed_at,
    'items', CASE WHEN h.prepared IS NOT NULL THEN
      (SELECT coalesce(jsonb_agg(i || jsonb_build_object(
        'assessedReadyQty',coalesce((a.ready->>(i->>'id'))::numeric,0),
        'assessedPurchaseQty',abs((i->>'qty')::numeric)-coalesce((a.ready->>(i->>'id'))::numeric,0)) ORDER BY i->>'id'),'[]'::jsonb)
       FROM jsonb_array_elements(erp_order_handoff_private.balances(s,h)) i)
    ELSE
      (SELECT coalesce(jsonb_agg(i || jsonb_build_object(
        'assessedReadyQty',(a.ready->>(i->>'id'))::numeric,
        'assessedPurchaseQty',abs((i->>'qty')::numeric)-(a.ready->>(i->>'id'))::numeric) ORDER BY i->>'id'),'[]'::jsonb)
       FROM jsonb_array_elements(s->'items') i) END) ||
   CASE WHEN a.approved_at IS NULL AND erp_order_handoff_private.state(s,h)='pending_accounts'
       THEN jsonb_build_object('revision',md5((s->'document')::text||a.ready::text||extract(epoch from a.assessed_at)::text))
       ELSE '{}'::jsonb END
 ELSE '{}'::jsonb END ||
 CASE WHEN EXISTS(SELECT 1 FROM erp_order_handoff_private.warehouse_assessments x
   WHERE x.order_number=s->>'orderNumber' AND x.approved_at=h.accounts_at)
 THEN jsonb_build_object('warehouseFirst',true) ELSE '{}'::jsonb END
 FROM (SELECT erp_order_handoff_private.withdrawal_state(s) info) w
 LEFT JOIN erp_order_handoff_private.warehouse_assessments a
  ON a.order_number=s->>'orderNumber' AND a.document=s->'document'
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.invalidate_one(p_number text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs;
BEGIN
 IF p_number IS NULL OR erp_order_handoff_private.in_receipt(p_number) THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM erp_order_handoff_private.warehouse_assessments WHERE order_number=p_number AND approved_at IS NULL)
    OR EXISTS(SELECT 1 FROM erp_order_handoff_private.warehouse_cycle_legacy WHERE order_number=p_number) THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
   s:=erp_order_handoff_private.source(p_number);
   DELETE FROM erp_order_handoff_private.warehouse_assessments a WHERE a.order_number=p_number AND a.approved_at IS NULL
     AND (a.document IS DISTINCT FROM s->'document' OR (s->>'approved')::boolean IS NOT TRUE);
   DELETE FROM erp_order_handoff_private.warehouse_cycle_legacy l WHERE l.order_number=p_number
     AND (l.document IS DISTINCT FROM s->'document' OR (s->>'approved')::boolean IS NOT TRUE);
 END IF;
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 IF h.order_number IS NULL THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 IF h.order_number IS NULL THEN RETURN; END IF;
 s:=erp_order_handoff_private.source(p_number);
 IF h.prepared IS NOT NULL AND (h.collected_at IS NOT NULL OR (s->>'progressed')::boolean) THEN RETURN; END IF;
 IF h.collected_at IS NOT NULL AND (s->>'progressed')::boolean THEN RETURN; END IF;
 IF h.document IS DISTINCT FROM s->'document' OR (s->>'approved')::boolean IS NOT TRUE OR h.collected_at IS NOT NULL THEN
  INSERT INTO erp_order_handoff_private.events(order_number,event_type,document)
    VALUES(p_number,'invalidated',h.document);
  DELETE FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.erp_order_handoff_page_v2(
 p_member text,p_mode text,p_tab text,p_query text,p_cursor bigint DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
 browsing boolean := coalesce(btrim(p_query),'')='';
BEGIN
 IF erp_order_handoff_private.page_access(p_member,p_mode,false) IS NOT TRUE THEN
   RAISE EXCEPTION 'Accounts/Warehouse page access required.' USING ERRCODE='42501';
 END IF;
 IF p_tab IS NULL OR p_tab NOT IN ('all','pending_accounts','preparing','ready','collected','approved','withdrawal_receiving','withdrawal_received','withdrawal_closed')
   OR length(coalesce(p_query,''))>120 OR (p_cursor IS NOT NULL AND (p_cursor<1 OR p_cursor>9999999999)) THEN
   RAISE EXCEPTION 'Invalid order filter.' USING ERRCODE='22023';
 END IF;
 WITH candidates AS MATERIALIZED (
   SELECT DISTINCT o.order_number::bigint n FROM public.orders o
   WHERE o.order_number::text ~ '^[1-9][0-9]{0,9}$'
     AND (p_cursor IS NULL OR o.order_number::bigint<p_cursor)
     AND erp_order_handoff_private.applies(to_jsonb(o))
     AND (erp_order_handoff_private.normal(o.sv_approval::text)='approved'
       OR erp_order_handoff_private.normal(o.status::text) ~ '(arrived|delivered|received)')
     AND (p_mode<>'warehouse' OR p_tab NOT IN ('preparing','ready','collected')
       OR erp_order_handoff_private.normal(o.order_type::text)='requestproducts')
     AND CASE
       WHEN p_tab IN ('withdrawal_receiving','withdrawal_received','withdrawal_closed') THEN p_mode='warehouse'
         AND erp_order_handoff_private.normal(o.order_type::text)='withdrawproducts'
         AND (
           EXISTS (SELECT 1 FROM erp_order_handoff_private.withdrawal_returns w WHERE w.order_number=o.order_number::text)
           OR (p_tab='withdrawal_receiving' AND EXISTS (
             SELECT 1 FROM erp_order_handoff_private.handoffs h WHERE h.order_number=o.order_number::text))
           OR (p_tab='withdrawal_received' AND (
             erp_order_handoff_private.normal(o.status::text) ~ '(arrived|delivered|received)'
             OR EXISTS (
               SELECT 1 FROM erp_order_handoff_private.handoffs h WHERE h.order_number=o.order_number::text
                 AND (h.collected_at IS NOT NULL OR h.prepared IS NOT NULL))
           ))
         )
       WHEN p_tab='pending_accounts' THEN erp_order_handoff_private.normal(o.sv_approval::text)='approved'
         AND NOT erp_order_handoff_private.progressed(to_jsonb(o))
         AND NOT erp_order_handoff_private.archived(to_jsonb(o))
       WHEN p_mode='warehouse' AND p_tab='preparing' THEN
         erp_order_handoff_private.normal(o.sv_approval::text)='approved'
         AND NOT erp_order_handoff_private.archived(to_jsonb(o))
         AND (NOT erp_order_handoff_private.progressed(to_jsonb(o)) OR EXISTS (
           SELECT 1 FROM erp_order_handoff_private.handoffs h WHERE h.order_number=o.order_number::text))
       WHEN p_tab='ready' THEN EXISTS (
         SELECT 1 FROM erp_order_handoff_private.handoffs h WHERE h.order_number=o.order_number::text)
       WHEN p_tab='collected' THEN erp_order_handoff_private.normal(o.status::text) ~ '(arrived|delivered|received)'
         OR EXISTS (SELECT 1 FROM erp_order_handoff_private.handoffs h WHERE h.order_number=o.order_number::text AND h.collected_at IS NOT NULL)
       WHEN p_mode='warehouse' AND p_tab='all' THEN true
       WHEN p_tab='approved' OR p_mode='warehouse' THEN erp_order_handoff_private.normal(o.status::text) ~ '(arrived|delivered|received)'
         OR EXISTS (SELECT 1 FROM erp_order_handoff_private.handoffs h WHERE h.order_number=o.order_number::text)
       ELSE true
     END
   ORDER BY n DESC LIMIT CASE WHEN browsing THEN 31 ELSE NULL END
 ), scanned AS MATERIALIZED (
   SELECT n FROM candidates ORDER BY n DESC LIMIT CASE WHEN browsing THEN 30 ELSE NULL END
 ), projected AS (
   SELECT n, erp_order_handoff_private.for_mode(
     CASE WHEN history.items IS NOT NULL THEN
       erp_order_handoff_private.payload(s,h) ||
        jsonb_build_object('state','collected','items',history.items,'historicalDelivery',true)
     ELSE erp_order_handoff_private.payload(s,h) END,
     p_mode) item
   FROM scanned
   CROSS JOIN LATERAL erp_order_handoff_private.source(n::text) s
   LEFT JOIN erp_order_handoff_private.handoffs h ON h.order_number=n::text
   CROSS JOIN LATERAL (SELECT CASE
     WHEN erp_order_handoff_private.state(s,h)='legacy' AND (s->>'valid')::boolean
     THEN erp_order_handoff_private.delivered_history_items(n::text)
     ELSE NULL END AS items) history
 ), eligible AS MATERIALIZED (
   SELECT n,item FROM projected
   WHERE (
     item->>'state' IN ('pending_accounts','preparing','ready','collected')
     OR (p_mode='warehouse' AND item->>'state' IN ('warehouse_review','withdrawal_receiving','withdrawal_received','withdrawal_closed')))

     AND (p_mode='accounts' OR item->>'state'<>'pending_accounts')
     AND CASE
       WHEN p_mode='warehouse' AND p_tab IN ('preparing','ready','collected') THEN
         erp_order_handoff_private.normal(item->>'type')='requestproducts'
           AND (erp_order_handoff_private.tab_matches(item,p_mode,p_tab)
             OR (p_tab='preparing' AND item->>'state'='warehouse_review'))
       WHEN p_mode='warehouse' AND p_tab IN ('withdrawal_receiving','withdrawal_received','withdrawal_closed') THEN
         erp_order_handoff_private.normal(item->>'type')='withdrawproducts' AND (
           item->>'state'=p_tab
           OR (p_tab='withdrawal_received' AND item->>'state'='withdrawal_closed')
           OR (item->>'withdrawalReturn' IS DISTINCT FROM 'true' AND (
             (p_tab='withdrawal_receiving' AND (
               erp_order_handoff_private.tab_matches(item,p_mode,'preparing')
               OR erp_order_handoff_private.tab_matches(item,p_mode,'ready')
             ))
             OR (p_tab='withdrawal_received'
               AND erp_order_handoff_private.tab_matches(item,p_mode,'collected'))
           ))
         )
       ELSE erp_order_handoff_private.tab_matches(item,p_mode,p_tab)
     END
     AND (browsing OR strpos(lower('ORD-'||n::text||' '||
       coalesce(item->>'owner','')||' '||coalesce(item->>'reason','')||' '||
       (item->'items')::text),lower(btrim(p_query)))>0)
   ORDER BY n DESC LIMIT 31
 ), shown AS (
   SELECT n,erp_order_handoff_private.tab_label(item,p_mode,CASE
     WHEN p_mode='warehouse' AND item->>'withdrawalReturn' IS DISTINCT FROM 'true'
       AND p_tab='withdrawal_receiving' THEN CASE
         WHEN erp_order_handoff_private.tab_matches(item,p_mode,'preparing') THEN 'preparing'
         ELSE 'ready' END
     WHEN p_mode='warehouse' AND item->>'withdrawalReturn' IS DISTINCT FROM 'true'
       AND p_tab='withdrawal_received' THEN 'collected'
     ELSE p_tab END) item
   FROM eligible ORDER BY n DESC LIMIT 30
 )
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY n DESC),'[]'::jsonb),
   'nextCursor',CASE WHEN browsing THEN
     CASE WHEN (SELECT count(*) FROM candidates)>30 THEN (SELECT min(n) FROM scanned) ELSE NULL END
     ELSE CASE WHEN (SELECT count(*) FROM eligible)>30 THEN min(n) ELSE NULL END
   END,
   'canAct',erp_order_handoff_private.page_access(p_member,p_mode,true)) INTO result FROM shown;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.erp_order_handoff_exact_v1(
  p_member text, p_mode text, p_number text
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  s jsonb;
  h erp_order_handoff_private.handoffs;
  item jsonb;
  history_items jsonb;
  st text;
  edit_allowed boolean;
BEGIN
  IF erp_order_handoff_private.page_access(p_member,p_mode,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Accounts/Warehouse page access required.' USING ERRCODE='42501';
  END IF;
  IF p_number IS NULL OR p_number !~ '^[1-9][0-9]{0,9}$' THEN
    RAISE EXCEPTION 'Invalid order number.' USING ERRCODE='22023';
  END IF;
  edit_allowed := erp_order_handoff_private.page_access(p_member,p_mode,true);

  -- Equivalent to the candidate predicate in list_v1, but it only touches
  -- the requested number before computing the expensive source/revision.
  IF EXISTS (
    SELECT 1 FROM public.orders o
    WHERE o.order_number::text=p_number
      AND erp_order_handoff_private.applies(to_jsonb(o))
      AND (erp_order_handoff_private.normal(o.sv_approval::text)='approved'
        OR erp_order_handoff_private.normal(o.status::text) ~ '(arrived|delivered|received)')
  ) THEN
    s := erp_order_handoff_private.source(p_number);
    SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
    st := erp_order_handoff_private.state(s,h);
    item := erp_order_handoff_private.payload(s,h);
    IF st='legacy' AND (s->>'valid')::boolean THEN
      history_items := erp_order_handoff_private.delivered_history_items(p_number);
      IF history_items IS NOT NULL THEN
        st := 'collected';
        item := item || jsonb_build_object('state','collected','items',history_items,'historicalDelivery',true);
      END IF;
    END IF;
    IF (st IN ('pending_accounts','preparing','ready','collected') AND (p_mode='accounts' OR st<>'pending_accounts'))
      OR (p_mode='warehouse' AND st IN ('warehouse_review','withdrawal_receiving','withdrawal_received','withdrawal_closed')) THEN
      item := erp_order_handoff_private.for_mode(item,p_mode);
      RETURN jsonb_build_object('orders',jsonb_build_array(item),'nextCursor',NULL,'canAct',edit_allowed);
    END IF;
  END IF;
  RETURN jsonb_build_object('orders','[]'::jsonb,'nextCursor',NULL,'canAct',edit_allowed);
END $$;

CREATE OR REPLACE FUNCTION public.erp_order_handoff_classify_v1(
 p_member text,p_number text,p_revision text,p_quantities jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; item jsonb; amount numeric; actor text; seen jsonb; at_time timestamptz;
BEGIN
 IF NOT coalesce(p_number~'^[1-9][0-9]{0,9}$',false) OR NOT coalesce(p_revision~'^[a-f0-9]{32}$',false)
    OR jsonb_typeof(p_quantities) IS DISTINCT FROM 'object' OR length(p_quantities::text)>60000
 THEN RAISE EXCEPTION 'Invalid availability review.' USING ERRCODE='22023'; END IF;
 IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
 THEN RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501'; END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-order-page:'||p_member||':orders.warehouse',0));
 seen:=public.erp_order_page_visible_records_v1(p_member,'orders.warehouse',ARRAY[p_number],ARRAY[]::text[]);
 IF erp_order_handoff_private.page_access(p_member,'warehouse',true) IS NOT TRUE
 OR ((seen->>'restricted')::boolean IS TRUE AND NOT coalesce(seen->'numbers' ? p_number,false))
 THEN RAISE EXCEPTION 'Warehouse access required for this order.' USING ERRCODE='42501'; END IF;
 s:=erp_order_handoff_private.source(p_number);
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 IF erp_order_handoff_private.state(s,h) IS DISTINCT FROM 'warehouse_review'
 OR md5((s->'document')::text) IS DISTINCT FROM p_revision
 THEN RETURN jsonb_build_object('ok',false,'error','Order changed or availability was already submitted. Refresh.'); END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p_quantities))<>jsonb_array_length(s->'items')
 THEN RETURN jsonb_build_object('ok',false,'error','Review every approved component, including zero available.'); END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(s->'items') LOOP
   IF jsonb_typeof(p_quantities->(item->>'id')) IS DISTINCT FROM 'number'
   THEN RETURN jsonb_build_object('ok',false,'error','Review every approved component.'); END IF;
   amount:=(p_quantities->>(item->>'id'))::numeric;
   IF amount<0 OR amount>abs((item->>'qty')::numeric) OR amount>1000000000 OR amount<>round(amount,6)
   THEN RETURN jsonb_build_object('ok',false,'error','Available quantity is invalid or exceeds required quantity.'); END IF;
 END LOOP;
 SELECT left(coalesce(nullif(btrim(name::text),''),'Team member'),160) INTO actor FROM public.team_members WHERE id::text=p_member;
 at_time:=clock_timestamp();
 INSERT INTO erp_order_handoff_private.warehouse_assessments(order_number,document,ready,actor_id,actor_name,assessed_at)
 VALUES(p_number,s->'document',p_quantities,p_member,actor,at_time)
 ON CONFLICT(order_number) DO UPDATE SET document=excluded.document,ready=excluded.ready,
 actor_id=excluded.actor_id,actor_name=excluded.actor_name,assessed_at=excluded.assessed_at,approved_at=NULL;
 INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_id,actor_name,document,at)
 VALUES(p_number,'warehouse_assessed',p_member,actor,
 jsonb_build_object('source',s->'document','available',p_quantities),at_time);
 RETURN jsonb_build_object('ok',true,'sentToAccounts',true);
END $$;
REVOKE ALL ON FUNCTION public.erp_order_handoff_classify_v1(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_classify_v1(text,text,text,jsonb) TO service_role;


CREATE OR REPLACE FUNCTION public.erp_accounts_order_sign_v1(
  p_member text, p_number text, p_revision text, p_signature text, p_confirmed boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; v erp_signatures_private.versions;
  actor text; seen jsonb; decision_at timestamptz;
  assessment erp_order_handoff_private.warehouse_assessments; quantities jsonb; referral bigint;
BEGIN
  IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$', false)
     OR NOT coalesce(p_revision ~ '^[a-f0-9]{32}$', false)
     OR NOT coalesce(p_signature ~ '^[1-9][0-9]{0,18}$', false) OR p_confirmed IS NOT TRUE THEN
    RAISE EXCEPTION 'Open the current order and confirm with your saved signature.' USING ERRCODE='22023';
  END IF;
  IF erp_order_handoff_private.page_access(p_member,'accounts',true) IS NOT TRUE THEN
    RAISE EXCEPTION 'Accounts edit access required.' USING ERRCODE='42501';
  END IF;
  -- Use the same lock order as review and the previous handoff decision.
  LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-order-page:'||p_member||':orders.accounts',0));
  seen := public.erp_order_page_visible_records_v1(p_member,'orders.accounts',ARRAY[p_number],ARRAY[]::text[]);
  IF erp_order_handoff_private.page_access(p_member,'accounts',true) IS NOT TRUE
     OR ((seen->>'restricted')::boolean IS TRUE AND NOT coalesce(seen->'numbers' ? p_number,false)) THEN
    RAISE EXCEPTION 'Accounts access required for this order.' USING ERRCODE='42501';
  END IF;
  s := erp_order_handoff_private.source(p_number);
  SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
  IF (erp_order_handoff_private.payload(s,h)->>'revision') IS DISTINCT FROM p_revision THEN
    RETURN jsonb_build_object('ok',false,'error','Order changed. Refresh and review it again.');
  END IF;
  IF erp_order_handoff_private.state(s,h) IS DISTINCT FROM 'pending_accounts' THEN
    RETURN jsonb_build_object('ok',false,'error','This order is no longer waiting for Accounts approval. Refresh the list.');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-signature-version:'||p_member,0));
  SELECT * INTO v FROM erp_signatures_private.versions WHERE member_id=p_member ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','Register your signature in Account before approving.'); END IF;
  IF v.id::text IS DISTINCT FROM p_signature THEN
    RETURN jsonb_build_object('ok',false,'error','Your signature changed. Cancel and reopen Sign & Approve.');
  END IF;
  SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160) INTO actor
    FROM public.team_members m WHERE m.id::text=p_member;
  SELECT * INTO assessment FROM erp_order_handoff_private.warehouse_assessments a
    WHERE a.order_number=p_number AND a.document=s->'document' AND a.approved_at IS NULL;
  decision_at := clock_timestamp();
  INSERT INTO erp_order_handoff_private.handoffs(order_number,document,accounts_by,accounts_name,accounts_at)
    VALUES(p_number,s->'document',p_member,actor,decision_at)
    ON CONFLICT(order_number) DO UPDATE SET document=excluded.document,accounts_by=excluded.accounts_by,
      accounts_name=excluded.accounts_name,accounts_at=excluded.accounts_at,
      warehouse_by=NULL,warehouse_name=NULL,warehouse_at=NULL,collected_at=NULL;
  INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_id,actor_name,document,at,accounts_signature_version_id)
    VALUES(p_number,'accounts_approved',p_member,actor,s->'document',decision_at,v.id);
  IF assessment.order_number IS NOT NULL THEN
    -- Ready stock was physically set aside by Warehouse. It becomes eligible
    -- for pickup only in this signed Accounts transaction.
    UPDATE erp_order_handoff_private.handoffs SET prepared=assessment.ready,
      warehouse_by=CASE WHEN EXISTS(SELECT 1 FROM jsonb_each_text(assessment.ready) x WHERE x.value::numeric>0) THEN assessment.actor_id END,
      warehouse_name=CASE WHEN EXISTS(SELECT 1 FROM jsonb_each_text(assessment.ready) x WHERE x.value::numeric>0) THEN assessment.actor_name END,
      warehouse_at=CASE WHEN EXISTS(SELECT 1 FROM jsonb_each_text(assessment.ready) x WHERE x.value::numeric>0) THEN assessment.assessed_at END
      WHERE order_number=p_number RETURNING * INTO h;
    UPDATE erp_order_handoff_private.warehouse_assessments SET approved_at=decision_at WHERE order_number=p_number;
    IF EXISTS (SELECT 1 FROM jsonb_each_text(assessment.ready) x WHERE x.value::numeric>0) THEN
      INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_id,actor_name,document,at)
        VALUES(p_number,'warehouse_ready',assessment.actor_id,assessment.actor_name,
          jsonb_build_object('source',s->'document','quantities',assessment.ready),decision_at);
    END IF;
    SELECT jsonb_object_agg(k,qty) INTO quantities FROM
      erp_order_handoff_private.procurement_items(erp_order_handoff_private.payload(s,h));
    IF quantities IS NOT NULL THEN
      INSERT INTO erp_order_handoff_private.procurement_referrals(order_number,accounts_at,sent_by,quantities)
        VALUES(p_number,decision_at,p_member,quantities) RETURNING id INTO referral;
      INSERT INTO public.erp_order_supervision_notification_events
        (id,recipient_id,owner_id,order_number,source_row_ids,category,title,body,url,next_attempt_at,email_done)
      SELECT 'procurement:'||referral||':'||md5(m.id::text),m.id::text,s->>'ownerId',p_number,ARRAY[]::text[],
        'orders','Accounts approved purchase requirements',
        'ORD-'||p_number||' has approved missing quantities to purchase.',
        '/next/procurement-orders?number='||p_number,now(),true
      FROM public.team_members m WHERE erp_order_handoff_private.procurement_access(m.id::text);
    END IF;
    RETURN jsonb_build_object('ok',true,'warehouseFirst',true,'referralId',referral::text);
  END IF;
  RETURN jsonb_build_object('ok',true);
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
 IF EXISTS(SELECT 1 FROM erp_order_handoff_private.warehouse_assessments a
    WHERE a.order_number=p_number AND a.approved_at=h.accounts_at) THEN
   RETURN jsonb_build_object('ok',false,'error','Purchases for this revision were authorized by Accounts. Reopen or restore the approved referral.');
 END IF;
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
REVOKE ALL ON FUNCTION public.erp_accounts_order_sign_v1(text,text,text,text,boolean),
 public.erp_procurement_send_shortages_v1(text,text,text),
 public.erp_order_handoff_page_v2(text,text,text,text,bigint),
 public.erp_order_handoff_exact_v1(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_accounts_order_sign_v1(text,text,text,text,boolean),
 public.erp_procurement_send_shortages_v1(text,text,text),
 public.erp_order_handoff_page_v2(text,text,text,text,bigint),
 public.erp_order_handoff_exact_v1(text,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
