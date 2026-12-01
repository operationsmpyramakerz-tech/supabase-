-- Accounts -> Warehouse -> Operations. No order or quantity backfill.
-- Deploy the matching application patch first; activate this migration afterward.
BEGIN;
DO $$
BEGIN
 IF to_regclass('public.orders') IS NULL OR to_regclass('public.app_pages') IS NULL
   OR to_regclass('public.team_member_page_access') IS NULL OR to_regclass('public.team_members') IS NULL THEN
   RAISE EXCEPTION 'Install the ERP order and Page Access schemas first.';
 END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS erp_order_handoff_private;
REVOKE ALL ON SCHEMA erp_order_handoff_private FROM PUBLIC,anon,authenticated;
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.handoffs (
 order_number text PRIMARY KEY,
 document jsonb NOT NULL,
 accounts_by text NOT NULL, accounts_name text NOT NULL, accounts_at timestamptz NOT NULL DEFAULT now(),
 warehouse_by text, warehouse_name text, warehouse_at timestamptz, collected_at timestamptz,
 CHECK ((warehouse_at IS NULL AND warehouse_by IS NULL AND warehouse_name IS NULL)
   OR (warehouse_at IS NOT NULL AND warehouse_by IS NOT NULL AND warehouse_name IS NOT NULL)),
 CHECK (collected_at IS NULL OR warehouse_at IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_number text NOT NULL,
 event_type text NOT NULL CHECK(event_type IN ('accounts_approved','warehouse_ready','collected','invalidated')),
 actor_id text, actor_name text, at timestamptz NOT NULL DEFAULT now(), document jsonb NOT NULL
);
REVOKE ALL ON ALL TABLES IN SCHEMA erp_order_handoff_private FROM PUBLIC,anon,authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA erp_order_handoff_private FROM PUBLIC,anon,authenticated;
LOCK TABLE public.app_pages IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
SELECT v.k,v.n,v.p,'Orders',v.s,true,true,true FROM
 (VALUES ('accounts-orders','Accounts Orders','/next/accounts-orders',25),
         ('warehouse-orders','Warehouse Orders','/next/warehouse-orders',26)) v(k,n,p,s)
WHERE NOT EXISTS (SELECT 1 FROM public.app_pages p WHERE p.page_key=v.k);
DO $$
BEGIN
 IF (SELECT count(*) FROM public.app_pages p WHERE (p.page_key,p.route_path) IN
   (('accounts-orders','/next/accounts-orders'),('warehouse-orders','/next/warehouse-orders'))
   AND p.is_active IS TRUE AND p.is_assignable IS TRUE AND p.visible_in_sidebar IS TRUE) <> 2 THEN
   RAISE EXCEPTION 'Conflicting Accounts/Warehouse page metadata.';
 END IF;
END $$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.normal(v text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT regexp_replace(lower(coalesce(v,'')),'[^a-z]','','g')
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.applies(r jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT erp_order_handoff_private.normal(r->>'order_type') IN ('requestproducts','withdrawproducts')
 AND nullif(btrim(r->>'source_proposal_id'),'') IS NULL
 AND coalesce(r->>'issue_description','') !~* '^\s*created from proposal:'
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.archived(r jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT erp_order_handoff_private.normal(r->>'status') IN ('archive','archived')
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.progressed(r jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT NOT erp_order_handoff_private.archived(r) AND
   (erp_order_handoff_private.normal(r->>'status') ~ '(shipp|arrived|delivered|received|ontheway|delivering|prepared)'
    OR coalesce(nullif(r->>'quantity_received_by_operations','')::numeric,0) <> 0
    OR coalesce(btrim(r->>'person_received_by_operations'),'') NOT IN ('','[]','null')
    OR coalesce(btrim(r->>'order_receipt'),'') NOT IN ('','[]','{}','null'))
$$;
-- Material excludes fulfillment-only fields, including operations receipt issues.
-- Include ALL rows/decisions to invalidate both approvals on edits or revocation.
CREATE OR REPLACE FUNCTION erp_order_handoff_private.material(r jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_object_agg(k,coalesce(r->k,'null'::jsonb)) ||
   jsonb_build_object('archived',erp_order_handoff_private.archived(r),'applicable',erp_order_handoff_private.applies(r),
    'effective_qty',coalesce(r->>'quantity_edited_by_supervisor',r->>'quantity_requested',r->>'quantity_progress'))
 FROM unnest(ARRAY['id','order_number','team_member_id','order_type','product_id','product_name','product_url',
 'unit_price','quantity_requested','quantity_edited_by_supervisor','sv_approval','operations_approval',
 'rejected_reason','reason','priority_level','requested_delivery_date','product_tag','kit_tag','customize_id','serial_number','source_kits']) k
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.source(p_number text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH r AS (
   SELECT to_jsonb(o) j FROM public.orders o WHERE o.order_number::text=p_number
 ), a AS (
   SELECT count(*) n, count(*) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) active,
    count(DISTINCT j->>'team_member_id') FILTER(WHERE NOT erp_order_handoff_private.archived(j)) owners,
    count(DISTINCT erp_order_handoff_private.normal(j->>'order_type')) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) types,
    bool_or(erp_order_handoff_private.applies(j)) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) applicable,
    bool_and(erp_order_handoff_private.applies(j) AND coalesce(j->>'team_member_id','')<>'') FILTER(WHERE NOT erp_order_handoff_private.archived(j)) all_applicable,
    bool_or(erp_order_handoff_private.progressed(j)) progressed,
    bool_and(erp_order_handoff_private.normal(j->>'sv_approval') IN ('approved','rejected'))
       FILTER(WHERE NOT erp_order_handoff_private.archived(j)) reviewed,
    count(*) FILTER(WHERE NOT erp_order_handoff_private.archived(j) AND
       erp_order_handoff_private.normal(j->>'sv_approval')='approved'
       AND erp_order_handoff_private.normal(j->>'operations_approval')<>'rejected'
       AND coalesce(btrim(j->>'rejected_reason'),'')='') approved,
    jsonb_agg(erp_order_handoff_private.material(j) ORDER BY j->>'id') document,
    jsonb_agg(jsonb_build_object('id',j->>'id','name',coalesce(j->>'product_name','Component'),
     'url',j->>'product_url','qty',coalesce(nullif(j->>'quantity_edited_by_supervisor','')::numeric,
       nullif(j->>'quantity_requested','')::numeric,nullif(j->>'quantity_progress','')::numeric,0),
     'unitPrice',coalesce(nullif(j->>'unit_price','')::numeric,0)) ORDER BY j->>'id')
       FILTER(WHERE NOT erp_order_handoff_private.archived(j) AND
        erp_order_handoff_private.normal(j->>'sv_approval')='approved'
        AND erp_order_handoff_private.normal(j->>'operations_approval')<>'rejected'
        AND coalesce(btrim(j->>'rejected_reason'),'')='') items,
    (jsonb_agg(j ORDER BY j->>'id') FILTER(WHERE NOT erp_order_handoff_private.archived(j)))->0 h
   FROM r
 )
 SELECT jsonb_build_object('applicable',coalesce(applicable,false),
  'valid',n BETWEEN 1 AND 500 AND owners=1 AND types=1 AND active>0 AND coalesce(all_applicable,false),
  'progressed',coalesce(progressed,false),'approved',coalesce(reviewed,false) AND approved>0,
  'active',active,'document',coalesce(document,'[]'::jsonb),'items',coalesce(items,'[]'::jsonb),
  'orderNumber',p_number,'type',h->>'order_type','owner',h->>'team_member_name','ownerId',h->>'team_member_id',
  'reason',h->>'reason','priority',h->>'priority_level',
  'created',coalesce(h->>'notion_created_time',h->>'created_time',h->>'created_at'),
  'delivery',h->>'requested_delivery_date')
 FROM a
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.state(s jsonb,h erp_order_handoff_private.handoffs)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE
  WHEN (s->>'applicable')::boolean IS NOT TRUE THEN 'not_applicable'
  WHEN (s->>'active')::int=0 THEN 'not_applicable'
  WHEN (s->>'progressed')::boolean THEN CASE WHEN h.collected_at IS NOT NULL THEN 'collected' ELSE 'legacy' END
  WHEN (s->>'valid')::boolean IS NOT TRUE THEN 'invalid'
  WHEN (s->>'approved')::boolean IS NOT TRUE THEN 'review_pending'
  WHEN h.order_number IS NULL OR h.document<>s->'document' OR h.collected_at IS NOT NULL THEN 'pending_accounts'
  WHEN h.warehouse_at IS NULL THEN 'preparing'
  ELSE 'ready' END
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.page_access(p_member text,p_mode text,p_edit boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(p_member ~ '^[A-Za-z0-9_-]{1,128}$',false) AND p_mode IN ('accounts','warehouse') AND EXISTS (
 SELECT 1 FROM public.app_pages p
 JOIN public.team_member_page_access a ON a.page_id::text=p.id::text
 JOIN public.team_members m ON m.id::text=a.team_member_id::text
 WHERE p.page_key=p_mode||'-orders' AND p.route_path='/next/'||p_mode||'-orders'
 AND p.is_active IS TRUE AND p.is_assignable IS TRUE AND a.team_member_id::text=p_member
 AND a.is_enabled IS TRUE AND coalesce(to_jsonb(m)->>'is_active','true')<>'false'
 AND lower(btrim(a.access_level::text)) IN ('view','edit','admin')
 AND (NOT p_edit OR lower(btrim(a.access_level::text)) IN ('edit','admin')))
$$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.payload(s jsonb,h erp_order_handoff_private.handoffs)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT (s-'document'-'applicable'-'valid'-'approved'-'progressed'-'active'-'ownerId') ||
 jsonb_build_object('state',erp_order_handoff_private.state(s,h),'revision',md5((s->'document')::text),
 'accountsBy',h.accounts_name,'accountsAt',h.accounts_at,'warehouseBy',h.warehouse_name,
 'warehouseAt',h.warehouse_at,'collectedAt',h.collected_at)
$$;
-- List only approved, unreceived orders and orders processed by this workflow.
-- The keyset cursor never splits the components of one order.
CREATE OR REPLACE FUNCTION erp_order_handoff_private.for_mode(p jsonb,p_mode text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN p_mode='warehouse' THEN jsonb_set(p,'{items}',
   coalesce((SELECT jsonb_agg(i-'unitPrice') FROM jsonb_array_elements(p->'items') i),'[]'::jsonb))
 ELSE p END
$$;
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
    AND (p_tab='all' OR (p_tab='approved' AND erp_order_handoff_private.state(s,h) IN ('preparing','ready','collected'))
     OR erp_order_handoff_private.state(s,h)=p_tab)
    AND (coalesce(btrim(p_query),'')='' OR strpos(lower('ORD-'||n::text||' '||coalesce(s->>'owner','')||' '||
      coalesce(s->>'reason','')||' '||(s->'items')::text),lower(btrim(p_query)))>0)
   ORDER BY n DESC LIMIT 31
 ), shown AS (SELECT * FROM eligible ORDER BY n DESC LIMIT 30)
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY n DESC),'[]'::jsonb),
  'nextCursor',CASE WHEN (SELECT count(*) FROM eligible)>30 THEN min(n) ELSE NULL END,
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
-- Operations status is consumed only by authenticated, already-scoped server
-- loaders, never by the browser with a service credential.
CREATE OR REPLACE FUNCTION public.erp_order_handoff_status_v1(p_numbers text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_object_agg(n,erp_order_handoff_private.state(s,h)),'{}'::jsonb)
 FROM (SELECT DISTINCT n FROM unnest(p_numbers) n WHERE n~'^[1-9][0-9]{0,9}$' LIMIT 500) q
 CROSS JOIN LATERAL erp_order_handoff_private.source(n) s
 LEFT JOIN erp_order_handoff_private.handoffs h ON h.order_number=n
 WHERE cardinality(p_numbers)<=500
$$;
-- Enforce on the actual order write, even if an old client or alternate API
-- tries to change quantities/status directly. Previously started orders are
-- grandfathered. Non-review proposal orders and maintenance are untouched.
CREATE OR REPLACE FUNCTION erp_order_handoff_private.guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r jsonb:=to_jsonb(NEW); before_row jsonb; n text; s jsonb; h erp_order_handoff_private.handoffs;
BEGIN
 IF TG_OP='UPDATE' THEN before_row:=to_jsonb(OLD); END IF;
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
 IF p_number IS NULL THEN RETURN; END IF;
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 IF h.order_number IS NULL THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 IF h.order_number IS NULL THEN RETURN; END IF;
 s:=erp_order_handoff_private.source(p_number);
 IF h.collected_at IS NOT NULL AND (s->>'progressed')::boolean THEN RETURN; END IF;
 IF h.document IS DISTINCT FROM s->'document' OR (s->>'approved')::boolean IS NOT TRUE OR h.collected_at IS NOT NULL THEN
  INSERT INTO erp_order_handoff_private.events(order_number,event_type,document)
    VALUES(p_number,'invalidated',h.document);
  DELETE FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.invalidate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n text;
BEGIN
 IF TG_OP='DELETE' THEN
  FOR n IN SELECT DISTINCT order_number::text FROM handoff_old ORDER BY 1 LOOP PERFORM erp_order_handoff_private.invalidate_one(n); END LOOP;
 ELSIF TG_OP='INSERT' THEN
  FOR n IN SELECT DISTINCT order_number::text FROM handoff_new ORDER BY 1 LOOP PERFORM erp_order_handoff_private.invalidate_one(n); END LOOP;
 ELSE
  FOR n IN SELECT order_number::text FROM handoff_old UNION SELECT order_number::text FROM handoff_new ORDER BY 1 LOOP
   PERFORM erp_order_handoff_private.invalidate_one(n);
  END LOOP;
 END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS erp_order_handoff_receive_guard ON public.orders;
CREATE TRIGGER erp_order_handoff_receive_guard BEFORE INSERT OR UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION erp_order_handoff_private.guard();
DROP TRIGGER IF EXISTS erp_order_handoff_invalidate_update ON public.orders;
CREATE TRIGGER erp_order_handoff_invalidate_update AFTER UPDATE ON public.orders
 REFERENCING OLD TABLE AS handoff_old NEW TABLE AS handoff_new FOR EACH STATEMENT EXECUTE FUNCTION erp_order_handoff_private.invalidate();
DROP TRIGGER IF EXISTS erp_order_handoff_invalidate_insert ON public.orders;
CREATE TRIGGER erp_order_handoff_invalidate_insert AFTER INSERT ON public.orders
 REFERENCING NEW TABLE AS handoff_new FOR EACH STATEMENT EXECUTE FUNCTION erp_order_handoff_private.invalidate();
DROP TRIGGER IF EXISTS erp_order_handoff_invalidate_delete ON public.orders;
CREATE TRIGGER erp_order_handoff_invalidate_delete AFTER DELETE ON public.orders
 REFERENCING OLD TABLE AS handoff_old FOR EACH STATEMENT EXECUTE FUNCTION erp_order_handoff_private.invalidate();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA erp_order_handoff_private FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.erp_order_handoff_list_v1(text,text,text,text,bigint),
 public.erp_order_handoff_decide_v1(text,text,text,text),public.erp_order_handoff_status_v1(text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_list_v1(text,text,text,text,bigint),
 public.erp_order_handoff_decide_v1(text,text,text,text),public.erp_order_handoff_status_v1(text[]) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
