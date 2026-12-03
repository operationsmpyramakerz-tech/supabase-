-- Per-component Warehouse preparation and bounded Operations pickup.
-- Apply after the handoff, pagination and legacy owner migrations.
-- No existing orders, accounts approvals, ready orders or receipts are rewritten.
BEGIN;
ALTER TABLE erp_order_handoff_private.handoffs ADD COLUMN IF NOT EXISTS prepared jsonb;
-- NULL means the pre-existing all-order workflow; a map marks an explicitly
-- managed order. Never infer readiness from received/approved status alone.
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.receipt_context (
 order_number text PRIMARY KEY, transaction_id bigint NOT NULL
);
REVOKE ALL ON erp_order_handoff_private.receipt_context FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.in_receipt(n text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM erp_order_handoff_private.receipt_context c
 WHERE c.order_number=n AND c.transaction_id=txid_current())
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.requires_complete_delivery(n text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE signed_order boolean:=false;
BEGIN
 IF to_regprocedure('erp_approvals_private.review_current_v1(text)') IS NOT NULL THEN
   EXECUTE 'SELECT coalesce((erp_approvals_private.review_current_v1($1)).status=''approved'',false)' INTO signed_order USING n;
 END IF;
 RETURN signed_order OR EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number::text=n
  AND erp_order_handoff_private.normal(o.order_type::text)='withdrawproducts');
END $$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.balances(s jsonb,h erp_order_handoff_private.handoffs)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH rows AS (
 SELECT i, abs((i->>'qty')::numeric) requested,
   CASE WHEN h.prepared IS NOT NULL THEN coalesce((h.prepared->>(i->>'id'))::numeric,0) ELSE 0 END prepared,
   abs(coalesce(nullif(to_jsonb(o)->>'quantity_received_by_operations','')::numeric,0)) received
 FROM jsonb_array_elements(s->'items') i JOIN public.orders o ON o.id::text=i->>'id'
 WHERE o.order_number::text=s->>'orderNumber'
 )
 SELECT coalesce(jsonb_agg(i || jsonb_build_object(
 'requestedQty',requested,'preparedQty',prepared,'collectedQty',received,
 'toPrepareQty',greatest(requested-prepared,0),'readyQty',greatest(prepared-received,0))
 ORDER BY i->>'id'),'[]'::jsonb) FROM rows
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.preparation_tabs(items jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT to_jsonb(array_remove(ARRAY[
 CASE WHEN bool_or((i->>'toPrepareQty')::numeric>0) THEN 'preparing' END,
 CASE WHEN bool_or((i->>'readyQty')::numeric>0) THEN 'ready' END,
 CASE WHEN bool_or((i->>'collectedQty')::numeric>0) THEN 'collected' END
 ],NULL))
 FROM jsonb_array_elements(items) i
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.state(s jsonb,h erp_order_handoff_private.handoffs)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE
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
  WHEN h.order_number IS NULL OR h.document<>s->'document' OR h.collected_at IS NOT NULL THEN 'pending_accounts'
  WHEN h.warehouse_at IS NULL THEN 'preparing'
  ELSE 'ready' END
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.payload(s jsonb,h erp_order_handoff_private.handoffs)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (s-'document'-'applicable'-'valid'-'approved'-'progressed'-'active'-'ownerId') ||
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
 ELSE '{}'::jsonb END
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.tab_matches(item jsonb,p_mode text,p_tab text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN p_mode='warehouse' AND item->>'managedPreparation'='true'
    AND p_tab IN ('preparing','ready','collected') THEN
      coalesce(item->'preparationTabs' ? p_tab,false)
 ELSE p_tab='all' OR (p_tab='approved' AND item->>'state' IN ('preparing','ready','collected'))
     OR item->>'state'=p_tab END
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.tab_label(item jsonb,p_mode text,p_tab text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN p_mode='warehouse' AND item->>'managedPreparation'='true'
     AND p_tab IN ('preparing','ready','collected')
 THEN item || jsonb_build_object('state',p_tab) ELSE item END
$$;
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
 IF p_tab IS NULL OR p_tab NOT IN ('all','pending_accounts','preparing','ready','collected','approved')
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
     AND CASE
       WHEN p_tab='pending_accounts' THEN erp_order_handoff_private.normal(o.sv_approval::text)='approved'
         AND NOT erp_order_handoff_private.progressed(to_jsonb(o))
         AND NOT erp_order_handoff_private.archived(to_jsonb(o))
       WHEN p_tab IN ('preparing','ready') THEN EXISTS (
         SELECT 1 FROM erp_order_handoff_private.handoffs h WHERE h.order_number=o.order_number::text)
       WHEN p_tab='collected' THEN erp_order_handoff_private.normal(o.status::text) ~ '(arrived|delivered|received)'
         OR EXISTS (SELECT 1 FROM erp_order_handoff_private.handoffs h WHERE h.order_number=o.order_number::text AND h.collected_at IS NOT NULL)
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
   WHERE item->>'state' IN ('pending_accounts','preparing','ready','collected')
     AND (p_mode='accounts' OR item->>'state'<>'pending_accounts')
     AND erp_order_handoff_private.tab_matches(item,p_mode,p_tab)
     AND (browsing OR strpos(lower('ORD-'||n::text||' '||
       coalesce(item->>'owner','')||' '||coalesce(item->>'reason','')||' '||
       (item->'items')::text),lower(btrim(p_query)))>0)
   ORDER BY n DESC LIMIT 31
 ), shown AS (SELECT n,erp_order_handoff_private.tab_label(item,p_mode,p_tab) item FROM eligible ORDER BY n DESC LIMIT 30)
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY n DESC),'[]'::jsonb),
   'nextCursor',CASE WHEN browsing THEN
     CASE WHEN (SELECT count(*) FROM candidates)>30 THEN (SELECT min(n) FROM scanned) ELSE NULL END
     ELSE CASE WHEN (SELECT count(*) FROM eligible)>30 THEN min(n) ELSE NULL END
   END,
   'canAct',erp_order_handoff_private.page_access(p_member,p_mode,true)) INTO result FROM shown;
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION public.erp_order_handoff_decide_v1(p_member text,p_mode text,p_number text,p_revision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; st text; actor text;
BEGIN
 IF erp_order_handoff_private.page_access(p_member,p_mode,true) IS NOT TRUE THEN
   RAISE EXCEPTION 'Edit access required.' USING ERRCODE='42501';
 END IF;
 IF p_mode='warehouse' THEN
   RETURN jsonb_build_object('ok',false,'error','Select component quantities to prepare in the updated Warehouse Orders page.');
 END IF;
 IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$',false) OR NOT coalesce(p_revision~'^[a-f0-9]{32}$',false) THEN
   RAISE EXCEPTION 'Invalid order or revision.' USING ERRCODE='22023';
 END IF;
 -- Same lock order as Orders Review signature decisions. Serializes against
 -- source edits, receipt updates and other handoff decisions.
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 IF erp_order_handoff_private.page_access(p_member,p_mode,true) IS NOT TRUE THEN
   RAISE EXCEPTION 'Edit access required.' USING ERRCODE='42501';
 END IF;
 SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160) INTO actor
 FROM public.team_members m WHERE m.id::text=p_member;
 s:=erp_order_handoff_private.source(p_number);
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 st:=erp_order_handoff_private.state(s,h);
 IF md5((s->'document')::text)<>p_revision THEN RETURN jsonb_build_object('ok',false,'error','Order changed. Refresh and review it again.'); END IF;
 IF p_mode='accounts' AND st='pending_accounts' THEN
  INSERT INTO erp_order_handoff_private.handoffs(order_number,document,accounts_by,accounts_name)
   VALUES(p_number,s->'document',p_member,actor)
   ON CONFLICT(order_number) DO UPDATE SET document=excluded.document,accounts_by=excluded.accounts_by,
    accounts_name=excluded.accounts_name,accounts_at=now(),warehouse_by=NULL,warehouse_name=NULL,warehouse_at=NULL,collected_at=NULL;
  INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_id,actor_name,document)
   VALUES(p_number,'accounts_approved',p_member,actor,s->'document');
 ELSIF p_mode='warehouse' AND st='preparing' THEN
  UPDATE erp_order_handoff_private.handoffs SET warehouse_by=p_member,warehouse_name=actor,warehouse_at=now() WHERE order_number=p_number;
  INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_id,actor_name,document)
   VALUES(p_number,'warehouse_ready',p_member,actor,s->'document');
 ELSE RETURN jsonb_build_object('ok',false,'error','This order is no longer waiting for this action. Refresh the list.'); END IF;
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 RETURN jsonb_build_object('ok',true,'order',erp_order_handoff_private.for_mode(erp_order_handoff_private.payload(s,h),p_mode));
END $$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r jsonb:=to_jsonb(NEW); before_row jsonb; n text; s jsonb; h erp_order_handoff_private.handoffs; signed_order boolean:=false;
BEGIN
 IF TG_OP='UPDATE' THEN before_row:=to_jsonb(OLD); END IF;
 n:=r->>'order_number';
 IF TG_OP='UPDATE' AND before_row->>'order_number' IS DISTINCT FROM n AND EXISTS (
   SELECT 1 FROM erp_order_handoff_private.handoffs x WHERE x.prepared IS NOT NULL
     AND x.order_number IN (n,before_row->>'order_number')) THEN
   RAISE EXCEPTION 'Cannot move a partially prepared order component.';
 END IF;
 IF EXISTS (SELECT 1 FROM erp_order_handoff_private.handoffs x WHERE x.order_number=n AND x.prepared IS NOT NULL) THEN
   IF erp_order_handoff_private.in_receipt(n) THEN RETURN NEW; END IF;
   IF (TG_OP='INSERT' AND erp_order_handoff_private.progressed(r))
     OR (TG_OP='UPDATE' AND (
       coalesce(nullif(r->>'quantity_received_by_operations','')::numeric,0) IS DISTINCT FROM
         coalesce(nullif(before_row->>'quantity_received_by_operations','')::numeric,0)
       OR (erp_order_handoff_private.progressed(r) AND NOT erp_order_handoff_private.progressed(before_row)
            AND NOT (erp_order_handoff_private.archived(before_row) AND abs(coalesce(nullif(before_row->>'quantity_received_by_operations','')::numeric,0))>0))
     )) THEN RAISE EXCEPTION 'Receive only Warehouse-ready quantities using Receive Components.' USING ERRCODE='23514'; END IF;
   IF TG_OP='UPDATE' AND erp_order_handoff_private.normal(r->>'status') IN ('arrived','delivered','received')
     AND erp_order_handoff_private.normal(before_row->>'status') NOT IN ('arrived','delivered','received')
     AND abs(coalesce(nullif(r->>'quantity_edited_by_supervisor','')::numeric,
       nullif(r->>'quantity_requested','')::numeric,nullif(r->>'quantity_progress','')::numeric,0))
       >abs(coalesce(nullif(r->>'quantity_received_by_operations','')::numeric,0)) THEN
     IF erp_order_handoff_private.requires_complete_delivery(n) THEN
       RAISE EXCEPTION 'Finish receiving all units of this component before marking it delivered. Other complete components may be delivered separately.' USING ERRCODE='23514';
     END IF;
   END IF;
   RETURN NEW;
 END IF;
 IF NOT (erp_order_handoff_private.applies(r) OR coalesce(erp_order_handoff_private.applies(before_row),false)) OR NOT erp_order_handoff_private.progressed(r)
  OR (TG_OP='UPDATE' AND erp_order_handoff_private.progressed(before_row)) THEN RETURN NEW; END IF;
 -- Restoring a legacy archived row with already recorded receipt data is
 -- not a new receipt. Do not allow a restore to increase its received qty.
 IF TG_OP='UPDATE' AND erp_order_handoff_private.archived(before_row)
   AND erp_order_handoff_private.progressed(jsonb_set(before_row,'{status}','"In progress"'::jsonb))
   AND (erp_order_handoff_private.material(before_row)-'archived')=(erp_order_handoff_private.material(r)-'archived')
   AND before_row->'quantity_received_by_operations' IS NOT DISTINCT FROM r->'quantity_received_by_operations'
   AND before_row->'person_received_by_operations' IS NOT DISTINCT FROM r->'person_received_by_operations'
   AND before_row->'order_receipt' IS NOT DISTINCT FROM r->'order_receipt' THEN RETURN NEW; END IF;
 n:=r->>'order_number';
 IF TG_OP='UPDATE' AND (before_row->>'order_number') IS DISTINCT FROM n THEN
   RAISE EXCEPTION 'Cannot move an order component while receiving.';
 END IF;
 IF NOT coalesce(n~'^[1-9][0-9]{0,9}$',false) THEN RAISE EXCEPTION 'Invalid order number.'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||n,0));
 s:=erp_order_handoff_private.source(n);
 IF (s->>'progressed')::boolean THEN RETURN NEW; END IF;
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=n;
 IF TG_OP='INSERT' OR erp_order_handoff_private.state(s,h)<>'ready'
   OR erp_order_handoff_private.material(before_row)<>erp_order_handoff_private.material(r) THEN
  RAISE EXCEPTION 'Accounts approval and Warehouse Ready for Pickup are required before receiving this order.' USING ERRCODE='23514';
 END IF;
 -- Record collection on first successful movement; rolled back if any
 -- existing review/receipt guard rejects the same transaction.
 UPDATE erp_order_handoff_private.handoffs SET collected_at=now() WHERE order_number=n AND collected_at IS NULL;
 INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_name,document)
 VALUES(n,'collected',nullif(r->>'person_received_by_operations',''),s->'document');
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.invalidate_one(p_number text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs;
BEGIN
 IF p_number IS NULL OR erp_order_handoff_private.in_receipt(p_number) THEN RETURN; END IF;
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

-- All preparation updates are cumulative, transactionally bounded by the
-- current approved document; the revision also binds previous preparations.
CREATE OR REPLACE FUNCTION public.erp_order_handoff_prepare_v1(p_member text,p_number text,p_revision text,p_quantities jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; item jsonb; entry record;
 actor text; amount numeric; prepared_map jsonb; payload jsonb;
BEGIN
 IF NOT erp_order_handoff_private.page_access(p_member,'warehouse',true) THEN
   RAISE EXCEPTION 'Edit access required.' USING ERRCODE='42501'; END IF;
 IF NOT coalesce(p_number~'^[1-9][0-9]{0,9}$',false) OR NOT coalesce(p_revision~'^[a-f0-9]{32}$',false)
    OR jsonb_typeof(p_quantities) IS DISTINCT FROM 'object' OR p_quantities='{}'::jsonb
    OR length(p_quantities::text)>60000 THEN
   RAISE EXCEPTION 'Invalid preparation request.' USING ERRCODE='22023'; END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 IF NOT erp_order_handoff_private.page_access(p_member,'warehouse',true) THEN
   RAISE EXCEPTION 'Edit access required.' USING ERRCODE='42501'; END IF;
 s:=erp_order_handoff_private.source(p_number);
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 payload:=erp_order_handoff_private.payload(s,h);
 IF h.order_number IS NULL OR payload->>'state' NOT IN ('preparing','ready','collected')
    OR NOT coalesce(payload->'preparationTabs' ? 'preparing',false)
    OR payload->>'revision'<>p_revision THEN
  RETURN jsonb_build_object('ok',false,'error','Order changed or no longer has components to prepare. Refresh and review it again.');
 END IF;
 prepared_map:=coalesce(h.prepared,'{}'::jsonb);
 FOR entry IN SELECT key,value FROM jsonb_each(p_quantities) LOOP
  SELECT i INTO item FROM jsonb_array_elements(payload->'items') i WHERE i->>'id'=entry.key;
  IF item IS NULL OR jsonb_typeof(entry.value)<>'number' THEN
    RETURN jsonb_build_object('ok',false,'error','Unknown component or invalid preparation quantity.'); END IF;
  amount:=(entry.value #>> '{}')::numeric;
  IF amount<=0 OR amount>1000000000 OR amount<>round(amount,6)
     OR amount>(item->>'toPrepareQty')::numeric THEN
    RETURN jsonb_build_object('ok',false,'error','Prepared quantity exceeds the remaining balance or is invalid.'); END IF;
  prepared_map:=jsonb_set(prepared_map,ARRAY[entry.key],to_jsonb((item->>'preparedQty')::numeric+amount),true);
 END LOOP;
 SELECT left(coalesce(nullif(btrim(name::text),''),'Team member'),160) INTO actor
 FROM public.team_members WHERE id::text=p_member;
 UPDATE erp_order_handoff_private.handoffs SET prepared=prepared_map || '{}'::jsonb,
   warehouse_by=p_member,warehouse_name=actor,warehouse_at=now() WHERE order_number=p_number RETURNING * INTO h;
 INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_id,actor_name,document)
 VALUES(p_number,'warehouse_ready',p_member,actor,jsonb_build_object('source',s->'document','quantities',p_quantities));
 RETURN jsonb_build_object('ok',true,'order',erp_order_handoff_private.for_mode(erp_order_handoff_private.payload(s,h),'warehouse'));
END $$;

-- Return quantities only to the server after the existing Operations scope
-- check. A managed group has independent pickup balances for each row.
CREATE OR REPLACE FUNCTION public.erp_order_handoff_pickup_v2(p_numbers text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_object_agg(n,jsonb_build_object(
 'state',erp_order_handoff_private.state(s,h),'managed',h.prepared IS NOT NULL,
 'revision',CASE WHEN h.prepared IS NOT NULL THEN erp_order_handoff_private.payload(s,h)->>'revision' ELSE NULL END,
 'completeBeforeDelivery',CASE WHEN h.prepared IS NOT NULL THEN erp_order_handoff_private.requires_complete_delivery(n) ELSE false END,
 'readyById',CASE WHEN h.prepared IS NOT NULL AND erp_order_handoff_private.state(s,h)='ready' THEN
  (SELECT coalesce(jsonb_object_agg(i->>'id',i->'readyQty'),'{}'::jsonb) FROM jsonb_array_elements(erp_order_handoff_private.balances(s,h)) i)
  ELSE '{}'::jsonb END)), '{}'::jsonb)
 FROM (SELECT DISTINCT n FROM unnest(p_numbers) n WHERE n~'^[1-9][0-9]{0,9}$' LIMIT 500) q
 CROSS JOIN LATERAL erp_order_handoff_private.source(n) s
 LEFT JOIN erp_order_handoff_private.handoffs h ON h.order_number=n
 WHERE cardinality(p_numbers)<=500
$$;

-- The service-only caller has already verified Operations page edit, ship
-- permission and the exact selected row IDs. Quantities and readiness are
-- checked again under the same lock as approval/preparation. No writes occur
-- for unselected components. Delivered legacy batches use the existing
-- atomic receipt RPC, with an exact redistribution of preparation balances.
CREATE OR REPLACE FUNCTION public.erp_order_handoff_receive_v2(p_number text,p_quantities jsonb,p_received_by text,p_receipt_number text,p_issue_description text,p_revision text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; payload jsonb; entry record; item jsonb; o public.orders%ROWTYPE;
 amount numeric; received numeric; requested numeric; direction numeric; prepared_map jsonb; result jsonb; new_id text;
 count_received integer:=0; new_ids jsonb:='[]'::jsonb; signed_order boolean:=false;
BEGIN
 IF NOT coalesce(p_number~'^[1-9][0-9]{0,9}$',false) OR jsonb_typeof(p_quantities) IS DISTINCT FROM 'object'
    OR p_quantities='{}'::jsonb OR length(p_quantities::text)>60000
    OR nullif(btrim(p_received_by),'') IS NULL THEN
   RAISE EXCEPTION 'Invalid prepared receipt.' USING ERRCODE='22023'; END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 s:=erp_order_handoff_private.source(p_number);
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 payload:=erp_order_handoff_private.payload(s,h);
 IF h.prepared IS NULL OR payload->>'state'<>'ready' OR p_revision IS DISTINCT FROM payload->>'revision' THEN
   RAISE EXCEPTION 'Warehouse preparation changed. Refresh the order before receiving.' USING ERRCODE='22023'; END IF;
 -- A signed, immutable approval cannot be rewritten by a fulfillment split.
 -- Receive successive quantities on the original row until complete, before
 -- delivering that component. Different components may be delivered separately.
 IF to_regprocedure('erp_approvals_private.review_current_v1(text)') IS NOT NULL THEN
   EXECUTE 'SELECT coalesce((erp_approvals_private.review_current_v1($1)).status=''approved'',false)' INTO signed_order USING p_number;
 END IF;
 prepared_map:=h.prepared;
 FOR entry IN SELECT key,value FROM jsonb_each(p_quantities) LOOP
  SELECT i INTO item FROM jsonb_array_elements(payload->'items') i WHERE i->>'id'=entry.key;
  IF item IS NULL OR jsonb_typeof(entry.value)<>'number' THEN RAISE EXCEPTION 'Invalid ready component.' USING ERRCODE='22023'; END IF;
  amount:=(entry.value #>> '{}')::numeric;
  IF amount<=0 OR amount>1000000000 OR amount<>round(amount,6) OR amount>(item->>'readyQty')::numeric THEN
   RAISE EXCEPTION 'Receipt exceeds the Warehouse-ready quantity. Refresh the order.' USING ERRCODE='22023'; END IF;
 END LOOP;
 INSERT INTO erp_order_handoff_private.receipt_context VALUES(p_number,txid_current());
 FOR entry IN SELECT key,value FROM jsonb_each(p_quantities) ORDER BY key LOOP
  SELECT * INTO o FROM public.orders WHERE id::text=entry.key AND order_number::text=p_number FOR UPDATE;
  SELECT i INTO item FROM jsonb_array_elements(payload->'items') i WHERE i->>'id'=entry.key;
  amount:=(entry.value #>> '{}')::numeric;
  requested:=(item->>'requestedQty')::numeric;
  received:=(item->>'collectedQty')::numeric;
  direction:=CASE WHEN (item->>'qty')::numeric<0 THEN -1 ELSE 1 END;
  IF erp_order_handoff_private.normal(o.status::text) IN ('arrived','delivered','received') THEN
   IF signed_order THEN RAISE EXCEPTION 'Signed order: finish receiving each component before delivering it. A delivered signed component cannot be split.' USING ERRCODE='22023'; END IF;
   IF to_regprocedure('public.operations_receive_remaining_v423(jsonb,text,text,text,boolean)') IS NULL
      OR erp_order_handoff_private.normal(o.order_type::text)<>'requestproducts' THEN
    RAISE EXCEPTION 'This delivered component requires the existing supported batch receipt workflow.' USING ERRCODE='22023'; END IF;
   -- This is a real managed earlier receipt, not a legacy zero-receipt stock
   -- reconciliation. Existing receipt/stock protections remain authoritative.
   result:=public.operations_receive_remaining_v423(jsonb_build_object(entry.key,amount),p_received_by,p_receipt_number,p_issue_description,false);
   new_id:=result->'newRowIds'->>0;
   IF received<=0 OR new_id IS NULL OR jsonb_array_length(result->'newRowIds')<>1 THEN
     RAISE EXCEPTION 'Unable to verify the new receipt batch.'; END IF;
   prepared_map:=jsonb_set(jsonb_set(prepared_map,ARRAY[entry.key],to_jsonb(received),true),
      ARRAY[new_id],to_jsonb((item->>'preparedQty')::numeric-received),true);
   new_ids:=new_ids||jsonb_build_array(new_id);
  ELSE
   UPDATE public.orders SET status='Shipped',
      quantity_received_by_operations=direction*(received+amount),
      quantity_remaining=direction*(requested-received-amount),
      person_received_by_operations=p_received_by,
      issue_description=CASE WHEN NOT signed_order THEN coalesce(nullif(btrim(p_issue_description),''),issue_description) ELSE issue_description END,
      receipt_number=CASE WHEN nullif(btrim(p_receipt_number),'') IS NULL THEN receipt_number
        WHEN nullif(btrim(receipt_number),'') IS NULL THEN p_receipt_number
        WHEN p_receipt_number=ANY(string_to_array(replace(receipt_number,', ',','),',')) THEN receipt_number
        ELSE receipt_number||', '||p_receipt_number END
     WHERE id::text=entry.key AND order_number::text=p_number;
  END IF;
  count_received:=count_received+1;
 END LOOP;
 s:=erp_order_handoff_private.source(p_number);
 IF (s->>'valid')::boolean IS NOT TRUE OR (s->>'approved')::boolean IS NOT TRUE THEN
   RAISE EXCEPTION 'Order approval changed during receipt.'; END IF;
 UPDATE erp_order_handoff_private.handoffs SET document=s->'document',prepared=prepared_map,
  collected_at=coalesce(collected_at,now()) WHERE order_number=p_number;
 INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_name,document)
 VALUES(p_number,'collected',p_received_by,jsonb_build_object('source',s->'document','quantities',p_quantities,'issue',p_issue_description));
 DELETE FROM erp_order_handoff_private.receipt_context WHERE order_number=p_number;
 RETURN jsonb_build_object('success',true,'receivedCount',count_received,'newRowIds',new_ids);
END $$;

CREATE OR REPLACE FUNCTION public.erp_order_handoff_list_v1(p_member text,p_mode text,p_tab text,p_query text,p_cursor bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 IF erp_order_handoff_private.page_access(p_member,p_mode,false) IS NOT TRUE THEN
   RAISE EXCEPTION 'Accounts/Warehouse page access required.' USING ERRCODE='42501';
 END IF;
 IF p_tab NOT IN ('all','pending_accounts','preparing','ready','collected','approved') OR length(coalesce(p_query,''))>120 THEN
   RAISE EXCEPTION 'Invalid order filter.' USING ERRCODE='22023';
 END IF;
 WITH numbers AS (
   SELECT DISTINCT o.order_number::bigint n FROM public.orders o
   WHERE o.order_number::text ~ '^[1-9][0-9]{0,9}$'
    AND (p_cursor IS NULL OR o.order_number::bigint<p_cursor)
    AND erp_order_handoff_private.applies(to_jsonb(o))
    AND erp_order_handoff_private.normal(o.sv_approval::text)='approved'
 ), eligible AS (
   SELECT n,erp_order_handoff_private.for_mode(erp_order_handoff_private.payload(s,h),p_mode) item
   FROM numbers CROSS JOIN LATERAL erp_order_handoff_private.source(n::text) s
   LEFT JOIN erp_order_handoff_private.handoffs h ON h.order_number=n::text
   WHERE erp_order_handoff_private.state(s,h) IN ('pending_accounts','preparing','ready','collected')
    AND (p_mode='accounts' OR erp_order_handoff_private.state(s,h)<>'pending_accounts')
    AND erp_order_handoff_private.tab_matches(erp_order_handoff_private.payload(s,h),p_mode,p_tab)
    AND (coalesce(btrim(p_query),'')='' OR strpos(lower('ORD-'||n::text||' '||coalesce(s->>'owner','')||' '||
      coalesce(s->>'reason','')||' '||(s->'items')::text),lower(btrim(p_query)))>0)
   ORDER BY n DESC LIMIT 31
 ), shown AS (SELECT n,erp_order_handoff_private.tab_label(item,p_mode,p_tab) item FROM eligible ORDER BY n DESC LIMIT 30)
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY n DESC),'[]'::jsonb),
  'nextCursor',CASE WHEN (SELECT count(*) FROM eligible)>30 THEN min(n) ELSE NULL END,
  'canAct',erp_order_handoff_private.page_access(p_member,p_mode,true)) INTO result FROM shown;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION erp_order_handoff_private.in_receipt(text),
 erp_order_handoff_private.requires_complete_delivery(text),
 erp_order_handoff_private.balances(jsonb,erp_order_handoff_private.handoffs),
 erp_order_handoff_private.preparation_tabs(jsonb),
 erp_order_handoff_private.tab_matches(jsonb,text,text),
 erp_order_handoff_private.tab_label(jsonb,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_order_handoff_prepare_v1(text,text,text,jsonb),
 public.erp_order_handoff_pickup_v2(text[]),
 public.erp_order_handoff_receive_v2(text,jsonb,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_prepare_v1(text,text,text,jsonb),
 public.erp_order_handoff_pickup_v2(text[]),
 public.erp_order_handoff_receive_v2(text,jsonb,text,text,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
