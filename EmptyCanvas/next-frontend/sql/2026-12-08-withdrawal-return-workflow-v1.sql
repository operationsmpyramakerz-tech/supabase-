-- Apply after the 2026-12-03 handoff migrations. No backfill or retroactive stock movement.
BEGIN;
DO $$ BEGIN
 IF to_regclass('public.stocktaking') IS NULL OR
    to_regprocedure('public.erp_order_handoff_pickup_v2(text[])') IS NULL OR
    to_regprocedure('public.erp_order_handoff_page_v2(text,text,text,text,bigint)') IS NULL OR
    to_regprocedure('public.erp_order_handoff_exact_v1(text,text,text)') IS NULL OR
    to_regprocedure('erp_order_handoff_private.in_receipt(text)') IS NULL THEN
   RAISE EXCEPTION 'Install the existing ERP Warehouse Handoff and Stocktaking migrations first.';
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS erp_order_handoff_private.withdrawal_returns (
 order_number text PRIMARY KEY,
 owner_id text NOT NULL, stock_column text NOT NULL, document jsonb NOT NULL,
 picked jsonb NOT NULL DEFAULT '{}', checked_in jsonb NOT NULL DEFAULT '{}',
 version bigint NOT NULL DEFAULT 0, closed boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.withdrawal_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 order_number text NOT NULL REFERENCES erp_order_handoff_private.withdrawal_returns,
 action text NOT NULL CHECK(action IN ('pickup','check-in','close')),
 actor_id text NOT NULL, actor_name text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
 quantities jsonb NOT NULL DEFAULT '{}', photos jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS withdrawal_events_order_idx ON erp_order_handoff_private.withdrawal_events(order_number,id);
REVOKE ALL ON erp_order_handoff_private.withdrawal_returns, erp_order_handoff_private.withdrawal_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE erp_order_handoff_private.withdrawal_events_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.withdrawal_stock_key(v text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT regexp_replace(replace(lower(btrim(coalesce(v,''))),'&','and'),'[^[:alnum:]]','','g')
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.withdrawal_stock_column(p_owner text)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE label text; k text; result text; matches int;
BEGIN
 SELECT coalesce(nullif(btrim(to_jsonb(m)->>'school'),''),nullif(btrim(to_jsonb(m)->>'stocktaking_column'),''),
   nullif(btrim(to_jsonb(m)->>'School'),''),nullif(btrim(to_jsonb(m)->>'Stocktaking Column'),'')) INTO label
 FROM public.team_members m WHERE m.id::text=p_owner;
 k:=erp_order_handoff_private.withdrawal_stock_key(label);
 IF k='' THEN RAISE EXCEPTION 'Assign the order owner a Stocktaking folder in Users Center first.' USING ERRCODE='23514'; END IF;
 -- Exact configured name first; normalized matches and established suffixes
 -- next, but never choose between ambiguous columns or a generic balance.
 WITH cols AS (
 SELECT attname::text n, CASE WHEN attname::text=label THEN 0
   WHEN erp_order_handoff_private.withdrawal_stock_key(attname::text)=k THEN 1 ELSE 2 END rank
 FROM pg_attribute WHERE attrelid='public.stocktaking'::regclass AND attnum>0 AND NOT attisdropped
  AND atttypid IN ('numeric'::regtype,'int2'::regtype,'int4'::regtype,'int8'::regtype,'float4'::regtype,'float8'::regtype)
  AND (attname::text=label OR erp_order_handoff_private.withdrawal_stock_key(attname::text) IN (k,k||'done',k||'2ndterm',regexp_replace(k,'done$','')))
  AND erp_order_handoff_private.withdrawal_stock_key(attname::text) NOT IN
    ('id','sourceorderid','sourceordernumber','orderid','ordernumber','quantity','qty','stock','price','unitprice','unityprice')
 )
 SELECT min(n),count(*) INTO result,matches FROM cols WHERE rank=(SELECT min(rank) FROM cols);
 IF matches<>1 THEN RAISE EXCEPTION 'The order owner needs one unambiguous numeric Stocktaking column.' USING ERRCODE='23514'; END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.withdrawal_state(s jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE w erp_order_handoff_private.withdrawal_returns; lines jsonb; state text; ready jsonb; events jsonb;
BEGIN
 IF erp_order_handoff_private.normal(s->>'type')<>'withdrawproducts' THEN RETURN NULL; END IF;
 SELECT * INTO w FROM erp_order_handoff_private.withdrawal_returns WHERE order_number=s->>'orderNumber';
 -- Already moving on the previous flow stays on that flow; never deduct it again.
 IF w.order_number IS NULL AND coalesce((s->>'progressed')::boolean,false) THEN RETURN NULL; END IF;
 IF (s->>'valid')::boolean IS NOT TRUE OR (s->>'approved')::boolean IS NOT TRUE THEN RETURN NULL; END IF;
 IF w.order_number IS NOT NULL AND w.document IS DISTINCT FROM s->'document' THEN RETURN NULL; END IF;
 IF w.order_number IS NULL AND EXISTS (
   SELECT 1 FROM public.orders o JOIN jsonb_array_elements(s->'items') i ON i->>'id'=o.id::text
   WHERE o.order_number::text=s->>'orderNumber' AND erp_order_handoff_private.normal(o.status::text) NOT IN ('inprogress','approved')
 ) THEN RETURN NULL; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(s->'items') i WHERE (i->>'qty')::numeric>=0) THEN RETURN NULL; END IF;
 SELECT coalesce(jsonb_agg(i || jsonb_build_object('requestedQty',abs((i->>'qty')::numeric),
    'pickedQty',p,'warehouseReceivedQty',c,'pickupQty',abs((i->>'qty')::numeric)-p,'inTransitQty',p-c) ORDER BY i->>'id'),'[]')
 INTO lines FROM jsonb_array_elements(s->'items') i
 CROSS JOIN LATERAL (SELECT coalesce((w.picked->>(i->>'id'))::numeric,0) p,coalesce((w.checked_in->>(i->>'id'))::numeric,0) c) q;
 SELECT coalesce(jsonb_object_agg(i->>'id',i->'pickupQty'),'{}') INTO ready FROM jsonb_array_elements(lines) i;
 state:=CASE WHEN w.closed THEN 'withdrawal_closed'
   WHEN w.order_number IS NULL THEN 'withdrawal_pickup'
   WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(lines) i WHERE (i->>'inTransitQty')::numeric>0) THEN 'withdrawal_receiving'
   ELSE 'withdrawal_received' END;
 RETURN jsonb_build_object('state',state,'withdrawalReturn',true,'items',lines,
    'revision',md5((s->'document')::text||':'||coalesce(w.version,0)::text),
    'readyById',ready,'canClose', state='withdrawal_received' AND
      NOT EXISTS (SELECT 1 FROM jsonb_array_elements(lines) i WHERE (i->>'pickupQty')::numeric>0));
END $$;

-- A movement's original lines stay immutable, including the signed approval.
-- This also keeps old edit/delete/mark-arrived code from debiting it again.
CREATE OR REPLACE FUNCTION erp_order_handoff_private.withdrawal_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n text;
BEGIN
 FOR n IN SELECT DISTINCT x FROM unnest(ARRAY[
   CASE WHEN TG_OP<>'INSERT' THEN OLD.order_number::text ELSE NULL END,
   CASE WHEN TG_OP<>'DELETE' THEN NEW.order_number::text ELSE NULL END]) x WHERE x IS NOT NULL LOOP
   IF EXISTS (SELECT 1 FROM erp_order_handoff_private.withdrawal_returns w WHERE w.order_number=n)
      AND NOT erp_order_handoff_private.in_receipt(n) THEN
     RAISE EXCEPTION 'This Withdrawal has an inventory movement. Use the Withdrawal return workflow.' USING ERRCODE='23514';
   END IF;
 END LOOP;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS erp_withdrawal_return_guard_v1 ON public.orders;
CREATE TRIGGER erp_withdrawal_return_guard_v1 BEFORE INSERT OR UPDATE OR DELETE ON public.orders
FOR EACH ROW EXECUTE FUNCTION erp_order_handoff_private.withdrawal_guard();

CREATE OR REPLACE FUNCTION erp_order_handoff_private.withdrawal_debit(o public.orders, p_column text, p_old numeric, p_new numeric)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE current_count int; recorded numeric; body jsonb; cols text; vals text;
BEGIN
 EXECUTE format('SELECT count(*)::int,min(%I)::numeric FROM public.stocktaking WHERE source_order_id::text=$1',p_column)
 INTO current_count,recorded USING o.id::text;
 IF (p_old=0 AND current_count<>0) OR (p_old>0 AND (current_count<>1 OR recorded IS DISTINCT FROM -p_old)) THEN
  RAISE EXCEPTION 'An existing Stocktaking debit does not match this Withdrawal. No changes were made.' USING ERRCODE='23514';
 END IF;
 IF p_old>0 THEN
  EXECUTE format('UPDATE public.stocktaking SET %I=$1 WHERE source_order_id::text=$2',p_column) USING -p_new,o.id::text;
 ELSE
  body:=jsonb_build_object('source_order_id',o.id,'source_order_number',o.order_number,
      'name',o.product_name,'product_name',o.product_name,'product_url',to_jsonb(o)->>'product_url',
      'order_type','Withdraw Products','tag','Withdrawal Components',
      'team_member_name',to_jsonb(o)->>'team_member_name',
      'id_code',to_jsonb(o)->>'id_code',
      'unit_price',to_jsonb(o)->'unit_price','unity_price',to_jsonb(o)->'unit_price',
      'customize_id',to_jsonb(o)->>'customize_id','product_tag',to_jsonb(o)->>'product_tag',
      'kit_tag',to_jsonb(o)->>'kit_tag',p_column,-p_new);
  SELECT string_agg(format('%I',a.attname),',' ORDER BY a.attnum),
         string_agg(format('r.%I',a.attname),',' ORDER BY a.attnum)
  INTO cols,vals FROM pg_attribute a WHERE a.attrelid='public.stocktaking'::regclass AND a.attnum>0
   AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity='' AND body ? a.attname::text
   AND body->a.attname::text <> 'null'::jsonb;
  EXECUTE 'INSERT INTO public.stocktaking ('||cols||') SELECT '||vals||
    ' FROM jsonb_populate_record(NULL::public.stocktaking,$1) r' USING body;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.erp_withdrawal_return_v1(p_actor text,p_number text,p_action text,p_revision text,
 p_ids text[],p_quantities jsonb,p_photos jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; v jsonb; w erp_order_handoff_private.withdrawal_returns; o public.orders;
 col text; line jsonb; entry record; amount numeric; before_qty numeric; new_qty numeric; actor_name text; debit_count int; debit_amount numeric;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('pickup','check-in','close')
    OR NOT coalesce(p_number~'^[1-9][0-9]{0,9}$',false) OR NOT coalesce(p_revision~'^[a-f0-9]{32}$',false)
    OR NOT coalesce(p_actor~'^[A-Za-z0-9_-]{1,128}$',false) THEN
  RAISE EXCEPTION 'Invalid Withdrawal action.' USING ERRCODE='22023';
 END IF;
 IF p_action='check-in' AND erp_order_handoff_private.page_access(p_actor,'warehouse',true) IS NOT TRUE THEN
  RAISE EXCEPTION 'Warehouse edit access required.' USING ERRCODE='42501';
 END IF;
 SELECT name INTO actor_name FROM public.team_members WHERE id::text=p_actor
   AND coalesce(to_jsonb(team_members)->>'is_active','true')<>'false';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Verified member identity required.' USING ERRCODE='42501'; END IF;
 IF p_action IN ('pickup','close') THEN
  IF jsonb_typeof(p_photos) IS DISTINCT FROM 'array' OR NOT (jsonb_array_length(p_photos) BETWEEN 1 AND 5)
     OR length(p_photos::text)>12000 OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_photos) f
       WHERE coalesce(f->>'url','') !~ '^https?://' OR coalesce(f->>'name','')='') THEN
   RAISE EXCEPTION 'Receipt photos are required.' USING ERRCODE='22023';
  END IF;
 END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 s:=erp_order_handoff_private.source(p_number);
 v:=erp_order_handoff_private.withdrawal_state(s);
 IF v IS NULL OR v->>'revision' IS DISTINCT FROM p_revision OR v->>'state'='withdrawal_closed' THEN
   RAISE EXCEPTION 'The Withdrawal changed or is closed. Reopen it before confirming.' USING ERRCODE='23514';
 END IF;
 IF p_action<>'check-in' AND (p_ids IS NULL OR cardinality(p_ids)>500
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(s->'document') i WHERE NOT (i->>'archived')::boolean AND NOT (i->>'id'=ANY(p_ids)))
    OR EXISTS (SELECT 1 FROM unnest(p_ids) i WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s->'document') d WHERE d->>'id'=i))) THEN
  RAISE EXCEPTION 'The full Withdrawal is not in your scope.' USING ERRCODE='42501';
 END IF;
 SELECT * INTO w FROM erp_order_handoff_private.withdrawal_returns WHERE order_number=p_number FOR UPDATE;
 IF p_action='close' THEN
  IF v->>'canClose' IS DISTINCT FROM 'true' OR w.order_number IS NULL THEN
   RAISE EXCEPTION 'Warehouse must receive all approved units before closing.' USING ERRCODE='23514';
  END IF;
 ELSE
  IF jsonb_typeof(p_quantities) IS DISTINCT FROM 'object' OR p_quantities='{}' OR length(p_quantities::text)>60000
     OR (p_action='check-in' AND v->>'state'<>'withdrawal_receiving') THEN
   RAISE EXCEPTION 'Enter at least one valid receipt quantity.' USING ERRCODE='22023';
  END IF;
 END IF;
 IF p_action='pickup' THEN
  LOCK TABLE public.team_members IN SHARE MODE;
  col:=erp_order_handoff_private.withdrawal_stock_column(s->>'ownerId');
  IF w.order_number IS NOT NULL AND (w.owner_id<>s->>'ownerId' OR w.stock_column<>col) THEN
    RAISE EXCEPTION 'The owner Stocktaking assignment changed after pickup. No deduction was recorded.' USING ERRCODE='23514';
  END IF;
  LOCK TABLE public.stocktaking IN SHARE ROW EXCLUSIVE MODE;
  IF w.order_number IS NULL THEN
   INSERT INTO erp_order_handoff_private.withdrawal_returns(order_number,owner_id,stock_column,document)
    VALUES(p_number,s->>'ownerId',col,s->'document') RETURNING * INTO w;
  END IF;
 END IF;
 INSERT INTO erp_order_handoff_private.receipt_context VALUES(p_number,txid_current());
 IF p_action='close' THEN
  -- Do not disguise a missing/edited debit as a completed Warehouse delivery.
  -- This is a read-only reconciliation of the existing Stocktaking movement.
  LOCK TABLE public.stocktaking IN SHARE MODE;
  FOR entry IN SELECT key,value FROM jsonb_each_text(w.picked) LOOP
   EXECUTE format('SELECT count(*)::int,min(%I)::numeric FROM public.stocktaking WHERE source_order_id::text=$1',w.stock_column)
    INTO debit_count,debit_amount USING entry.key;
   IF debit_count<>1 OR debit_amount IS DISTINCT FROM -entry.value::numeric THEN
    RAISE EXCEPTION 'The original Stocktaking debit was changed. Reconcile the movement before closing.' USING ERRCODE='23514';
   END IF;
  END LOOP;
  UPDATE public.orders SET status='Arrived',order_receipt=(jsonb_populate_record(NULL::public.orders,jsonb_build_object('order_receipt',p_photos))).order_receipt
  WHERE order_number::text=p_number AND id::text IN (SELECT i->>'id' FROM jsonb_array_elements(v->'items') i);
  w.closed:=true;
 ELSE
  FOR entry IN SELECT key,value FROM jsonb_each(p_quantities) ORDER BY key LOOP
   SELECT i INTO line FROM jsonb_array_elements(v->'items') i WHERE i->>'id'=entry.key;
   IF line IS NULL OR jsonb_typeof(entry.value) IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'Unapproved component or invalid quantity.' USING ERRCODE='22023';
   END IF;
   amount:=(entry.value #>> '{}')::numeric;
   IF amount<=0 OR amount>1e9 OR amount<>round(amount,6) OR
     amount>(line->>(CASE WHEN p_action='pickup' THEN 'pickupQty' ELSE 'inTransitQty' END))::numeric THEN
    RAISE EXCEPTION 'Quantity exceeds the remaining balance for this step.' USING ERRCODE='23514';
   END IF;
   IF p_action='pickup' THEN
    SELECT * INTO STRICT o FROM public.orders WHERE order_number::text=p_number AND id::text=entry.key;
    before_qty:=(line->>'pickedQty')::numeric;
    new_qty:=before_qty+amount;
    PERFORM erp_order_handoff_private.withdrawal_debit(o,col,before_qty,new_qty);
    w.picked:=jsonb_set(w.picked,ARRAY[entry.key],to_jsonb(new_qty),true);
    UPDATE public.orders SET status='Shipped',quantity_received_by_operations=-new_qty,
      quantity_remaining=-((line->>'requestedQty')::numeric-new_qty),person_received_by_operations=actor_name
    WHERE id=o.id;
   ELSE
    w.checked_in:=jsonb_set(w.checked_in,ARRAY[entry.key],to_jsonb((line->>'warehouseReceivedQty')::numeric+amount),true);
   END IF;
  END LOOP;
 END IF;
 UPDATE erp_order_handoff_private.withdrawal_returns SET picked=w.picked,checked_in=w.checked_in,
   version=w.version+1,closed=w.closed WHERE order_number=p_number;
 INSERT INTO erp_order_handoff_private.withdrawal_events(order_number,action,actor_id,actor_name,quantities,photos)
 VALUES(p_number,p_action,p_actor,actor_name,coalesce(p_quantities,'{}'),CASE WHEN p_action='check-in' THEN '[]' ELSE p_photos END);
 DELETE FROM erp_order_handoff_private.receipt_context WHERE order_number=p_number;
 RETURN jsonb_build_object('ok',true);
END $$;

CREATE OR REPLACE FUNCTION public.erp_withdrawal_receipt_history_v1(p_number text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('action',action,'actor',actor_name,'at',at,'quantities',quantities,'photos',photos) ORDER BY id),'[]')
 FROM (SELECT * FROM erp_order_handoff_private.withdrawal_events WHERE order_number=p_number ORDER BY id DESC LIMIT 100) events
$$;
REVOKE ALL ON FUNCTION erp_order_handoff_private.withdrawal_stock_key(text),erp_order_handoff_private.withdrawal_stock_column(text),
 erp_order_handoff_private.withdrawal_state(jsonb),erp_order_handoff_private.withdrawal_guard(),
 erp_order_handoff_private.withdrawal_debit(public.orders,text,numeric,numeric) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_withdrawal_return_v1(text,text,text,text,text[],jsonb,jsonb),
 public.erp_withdrawal_receipt_history_v1(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_withdrawal_return_v1(text,text,text,text,text[],jsonb,jsonb),
 public.erp_withdrawal_receipt_history_v1(text) TO service_role;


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
  WHEN h.order_number IS NULL OR h.document<>s->'document' OR h.collected_at IS NOT NULL THEN 'pending_accounts'
  WHEN h.warehouse_at IS NULL THEN 'preparing'
  ELSE 'ready' END
 FROM (SELECT erp_order_handoff_private.withdrawal_state(s) info) w
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.payload(s jsonb,h erp_order_handoff_private.handoffs)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN w.info IS NOT NULL THEN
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
 ELSE '{}'::jsonb END END
 FROM (SELECT erp_order_handoff_private.withdrawal_state(s) info) w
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
     AND CASE
       WHEN p_tab IN ('withdrawal_receiving','withdrawal_received','withdrawal_closed') THEN p_mode='warehouse'
         AND EXISTS (SELECT 1 FROM erp_order_handoff_private.withdrawal_returns w WHERE w.order_number=o.order_number::text)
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
   WHERE (
     item->>'state' IN ('pending_accounts','preparing','ready','collected')
     OR (p_mode='warehouse' AND item->>'state' IN ('withdrawal_receiving','withdrawal_received','withdrawal_closed')))

     AND (p_mode='accounts' OR item->>'state'<>'pending_accounts')
     AND (erp_order_handoff_private.tab_matches(item,p_mode,p_tab)
        OR (p_mode='warehouse' AND p_tab='withdrawal_received' AND item->>'state'='withdrawal_closed'))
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
      OR (p_mode='warehouse' AND st IN ('withdrawal_receiving','withdrawal_received','withdrawal_closed')) THEN
      item := erp_order_handoff_private.for_mode(item,p_mode);
      RETURN jsonb_build_object('orders',jsonb_build_array(item),'nextCursor',NULL,'canAct',edit_allowed);
    END IF;
  END IF;
  RETURN jsonb_build_object('orders','[]'::jsonb,'nextCursor',NULL,'canAct',edit_allowed);
END $$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r jsonb:=to_jsonb(NEW); before_row jsonb; n text; s jsonb; h erp_order_handoff_private.handoffs; signed_order boolean:=false;
BEGIN
 IF TG_OP='UPDATE' THEN before_row:=to_jsonb(OLD); END IF;
 n:=r->>'order_number';
 IF erp_order_handoff_private.in_receipt(n) AND EXISTS
   (SELECT 1 FROM erp_order_handoff_private.withdrawal_returns w WHERE w.order_number=n) THEN RETURN NEW; END IF;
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

CREATE OR REPLACE FUNCTION public.erp_order_handoff_pickup_v2(p_numbers text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_object_agg(n,CASE WHEN w.info IS NOT NULL THEN (w.info-'items') || jsonb_build_object(
 'managed',true,'movementById',(SELECT jsonb_object_agg(i->>'id',
    jsonb_build_object('warehouseReceivedQty',i->'warehouseReceivedQty','inTransitQty',i->'inTransitQty'))
   FROM jsonb_array_elements(w.info->'items') i),
 'state',CASE WHEN w.info->>'state'='withdrawal_closed' THEN 'withdrawal_closed'
 WHEN EXISTS (SELECT 1 FROM jsonb_each_text(w.info->'readyById') x WHERE x.value::numeric>0) THEN 'ready' ELSE 'collected' END)
 ELSE jsonb_build_object(
 'state',erp_order_handoff_private.state(s,h),'managed',h.prepared IS NOT NULL,
 'revision',CASE WHEN h.prepared IS NOT NULL THEN erp_order_handoff_private.payload(s,h)->>'revision' ELSE NULL END,
 'completeBeforeDelivery',CASE WHEN h.prepared IS NOT NULL THEN erp_order_handoff_private.requires_complete_delivery(n) ELSE false END,
 'readyById',CASE WHEN h.prepared IS NOT NULL AND erp_order_handoff_private.state(s,h)='ready' THEN
  (SELECT coalesce(jsonb_object_agg(i->>'id',i->'readyQty'),'{}'::jsonb) FROM jsonb_array_elements(erp_order_handoff_private.balances(s,h)) i)
  ELSE '{}'::jsonb END) END), '{}'::jsonb)
 FROM (SELECT DISTINCT n FROM unnest(p_numbers) n WHERE n~'^[1-9][0-9]{0,9}$' LIMIT 500) q
 CROSS JOIN LATERAL erp_order_handoff_private.source(n) s
 LEFT JOIN erp_order_handoff_private.handoffs h ON h.order_number=n
 CROSS JOIN LATERAL (SELECT erp_order_handoff_private.withdrawal_state(s) info) w
 WHERE cardinality(p_numbers)<=500
$$;
NOTIFY pgrst, 'reload schema';
COMMIT;
