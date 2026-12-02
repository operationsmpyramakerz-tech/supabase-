-- Accounts/Warehouse list pagination. Apply after the original handoff migration.
-- Reinstall the identical read-only delivered-history helper for deployments
-- that missed the prior history migration. No order rows, handoffs, triggers,
-- permissions, workflow decisions or exact-detail RPCs are modified.
BEGIN;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.delivered_history_items(p_number text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH active AS (
   SELECT to_jsonb(o) j FROM public.orders o
   WHERE o.order_number::text=p_number
     AND NOT erp_order_handoff_private.archived(to_jsonb(o))
     AND erp_order_handoff_private.applies(to_jsonb(o))
 ), components AS (
   SELECT j,
    erp_order_handoff_private.normal(j->>'status') status,
    coalesce(nullif(j->>'quantity_edited_by_supervisor','')::numeric,
      nullif(j->>'quantity_requested','')::numeric,
      nullif(j->>'quantity_progress','')::numeric,0) qty,
    coalesce(nullif(j->>'quantity_received_by_operations','')::numeric,0) received,
    nullif(j->>'quantity_remaining','')::numeric remaining
   FROM active
   WHERE erp_order_handoff_private.normal(j->>'sv_approval')<>'rejected'
     AND erp_order_handoff_private.normal(j->>'operations_approval')<>'rejected'
     AND coalesce(btrim(j->>'rejected_reason'),'')=''
 )
 SELECT CASE WHEN count(*)>0 AND bool_and(
   status ~ '(arrived|delivered|received)' AND status !~ '(partial|notreceived|undelivered|notdelivered)'
   AND abs(round(coalesce(remaining,qty-received),6))=0
 ) THEN jsonb_agg(jsonb_build_object(
   'id',j->>'id','name',coalesce(j->>'product_name','Component'),
   'url',j->>'product_url','qty',qty,
   'unitPrice',coalesce(nullif(j->>'unit_price','')::numeric,0)
 ) ORDER BY j->>'id') ELSE NULL END
 FROM components
$$;

-- Separate list-only RPC so existing exact-detail and approval callers keep
-- their original contract. Browse a bounded window of distinct order numbers
-- rather than projecting the whole database on every tab change. The cursor
-- advances across scanned numbers, not just those matching the selected tab.
-- Text searches retain the existing full, filtered search semantics.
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
     AND (p_tab='all' OR (p_tab='approved' AND item->>'state' IN ('preparing','ready','collected'))
       OR item->>'state'=p_tab)
     AND (browsing OR strpos(lower('ORD-'||n::text||' '||
       coalesce(item->>'owner','')||' '||coalesce(item->>'reason','')||' '||
       (item->'items')::text),lower(btrim(p_query)))>0)
   ORDER BY n DESC LIMIT 31
 ), shown AS (SELECT * FROM eligible ORDER BY n DESC LIMIT 30)
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY n DESC),'[]'::jsonb),
   'nextCursor',CASE WHEN browsing THEN
     CASE WHEN (SELECT count(*) FROM candidates)>30 THEN (SELECT min(n) FROM scanned) ELSE NULL END
     ELSE CASE WHEN (SELECT count(*) FROM eligible)>30 THEN min(n) ELSE NULL END
   END,
   'canAct',erp_order_handoff_private.page_access(p_member,p_mode,true)) INTO result FROM shown;
 RETURN result;
END $$;

-- Install the already-released exact lookup only if absent. This lets old
-- deployments open the newly visible historical cards without changing an
-- installed exact-detail implementation or its callers.
DO $install_exact$
BEGIN
 IF to_regprocedure('public.erp_order_handoff_exact_v1(text,text,text)') IS NULL THEN
   EXECUTE $definition$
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
    IF st IN ('pending_accounts','preparing','ready','collected')
      AND (p_mode='accounts' OR st<>'pending_accounts') THEN
      item := erp_order_handoff_private.for_mode(item,p_mode);
      RETURN jsonb_build_object('orders',jsonb_build_array(item),'nextCursor',NULL,'canAct',edit_allowed);
    END IF;
  END IF;
  RETURN jsonb_build_object('orders','[]'::jsonb,'nextCursor',NULL,'canAct',edit_allowed);
END $$;

$definition$;
   REVOKE ALL ON FUNCTION public.erp_order_handoff_exact_v1(text,text,text) FROM PUBLIC,anon,authenticated;
   GRANT EXECUTE ON FUNCTION public.erp_order_handoff_exact_v1(text,text,text) TO service_role;
 END IF;
END $install_exact$;

REVOKE ALL ON FUNCTION erp_order_handoff_private.delivered_history_items(text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.erp_order_handoff_page_v2(text,text,text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_page_v2(text,text,text,text,bigint) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
