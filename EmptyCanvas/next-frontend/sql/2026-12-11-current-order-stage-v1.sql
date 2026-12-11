-- Read only. Called by the authenticated Current Orders loader with numbers
-- extracted from complete, already-authorized order groups. Never called by
-- the browser. The result contains only stage identifiers, not order records.
BEGIN;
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
     WHERE r.order_number=n AND r.accounts_at=(h).accounts_at
     ORDER BY r.id DESC LIMIT 1)
  END procurement
  FROM scoped
 )
 SELECT coalesce(jsonb_object_agg(n,jsonb_strip_nulls(jsonb_build_object('state',state,'procurement',procurement))),'{}'::jsonb)
 FROM stage
$$;
REVOKE ALL ON FUNCTION public.erp_current_order_stages_v1(text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_current_order_stages_v1(text[]) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
