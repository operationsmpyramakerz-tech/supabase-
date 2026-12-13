-- Read-only list routing for separate Request Products and Withdraw Products pages.
-- Does not change stock, orders, receipts, or Page Access. Old Withdraw Products
-- records remain browseable on the Withdrawal page with their original statuses.
BEGIN;
DO $$
BEGIN
 IF to_regclass('erp_order_handoff_private.withdrawal_returns') IS NULL
   OR to_regprocedure('public.erp_order_handoff_page_v2(text,text,text,text,bigint)') IS NULL THEN
   RAISE EXCEPTION 'Install the existing Withdrawal Return Workflow migration first.';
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
     AND CASE
       WHEN p_mode='warehouse' AND p_tab IN ('preparing','ready','collected') THEN
         erp_order_handoff_private.normal(item->>'type')='requestproducts'
           AND erp_order_handoff_private.tab_matches(item,p_mode,p_tab)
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

REVOKE ALL ON FUNCTION public.erp_order_handoff_page_v2(text,text,text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_page_v2(text,text,text,text,bigint) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
