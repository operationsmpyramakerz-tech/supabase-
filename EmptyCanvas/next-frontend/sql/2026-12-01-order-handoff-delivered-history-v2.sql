-- Read-only history for delivered product orders which predate the handoff.
-- Apply AFTER 2026-12-01-order-accounts-warehouse-handoff-v1.sql.
-- No order rows, stock, quantities, approvals, audit events or triggers are changed.
BEGIN;

-- The existing workflow intentionally calls shipped/already-started orders
-- without a real collection record "legacy". Only fully delivered history
-- qualifies for display as completed. Rejected/archived components do not
-- belong to the fulfilled order; never infer completion from receipt alone.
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

-- Preserve the existing RPC signature, access checks, revision hash, cursor
-- contract and ordinary workflow state. A legacy delivered order is
-- projected as collected ONLY by this list, not by the decision/receipt RPCs.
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
     AND (erp_order_handoff_private.normal(o.sv_approval::text)='approved'
       OR erp_order_handoff_private.normal(o.status::text) ~ '(arrived|delivered|received)')
 ), projected AS (
   SELECT n, erp_order_handoff_private.for_mode(
     CASE WHEN history.items IS NOT NULL THEN
       erp_order_handoff_private.payload(s,h) ||
        jsonb_build_object('state','collected','items',history.items,'historicalDelivery',true)
     ELSE erp_order_handoff_private.payload(s,h) END,
     p_mode) item
   FROM numbers
   CROSS JOIN LATERAL erp_order_handoff_private.source(n::text) s
   LEFT JOIN erp_order_handoff_private.handoffs h ON h.order_number=n::text
   CROSS JOIN LATERAL (SELECT CASE
     WHEN erp_order_handoff_private.state(s,h)='legacy' AND (s->>'valid')::boolean
     THEN erp_order_handoff_private.delivered_history_items(n::text)
     ELSE NULL END AS items) history
 ), eligible AS (
   SELECT n,item FROM projected
   WHERE item->>'state' IN ('pending_accounts','preparing','ready','collected')
     AND (p_mode='accounts' OR item->>'state'<>'pending_accounts')
     AND (p_tab='all' OR (p_tab='approved' AND item->>'state' IN ('preparing','ready','collected'))
       OR item->>'state'=p_tab)
     AND (coalesce(btrim(p_query),'')='' OR strpos(lower('ORD-'||n::text||' '||
       coalesce(item->>'owner','')||' '||coalesce(item->>'reason','')||' '||
       (item->'items')::text),lower(btrim(p_query)))>0)
   ORDER BY n DESC LIMIT 31
 ), shown AS (SELECT * FROM eligible ORDER BY n DESC LIMIT 30)
 SELECT jsonb_build_object('orders',coalesce(jsonb_agg(item ORDER BY n DESC),'[]'::jsonb),
   'nextCursor',CASE WHEN (SELECT count(*) FROM eligible)>30 THEN min(n) ELSE NULL END,
   'canAct',erp_order_handoff_private.page_access(p_member,p_mode,true)) INTO result FROM shown;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION erp_order_handoff_private.delivered_history_items(text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.erp_order_handoff_list_v1(text,text,text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_list_v1(text,text,text,text,bigint) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
