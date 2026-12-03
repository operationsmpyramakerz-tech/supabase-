-- Restore eligibility for supervisor-approved legacy orders with missing owner IDs.
-- Apply after the original Accounts/Warehouse handoff migration.
-- No order data, permissions, approvals, receipts or workflow triggers are changed.
BEGIN;
DO $$
BEGIN
 IF to_regprocedure('erp_order_handoff_private.source(text)') IS NULL
    OR to_regclass('public.team_members') IS NULL THEN
   RAISE EXCEPTION 'Install the original Accounts/Warehouse handoff and Team Members schemas first.';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.source(p_number text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH raw AS (
   SELECT to_jsonb(o) j FROM public.orders o WHERE o.order_number::text=p_number
 ), r AS MATERIALIZED (
   SELECT j, CASE
     -- Explicit IDs remain authoritative, even if the display name differs.
     WHEN nullif(btrim(j->>'team_member_id'),'') IS NOT NULL THEN j->>'team_member_id'
     -- Only resolve missing IDs using an exact, unambiguous directory match.
     WHEN NOT erp_order_handoff_private.archived(j)
       AND nullif(btrim(j->>'team_member_name'),'') IS NOT NULL THEN (
       SELECT min(m.id::text) FROM public.team_members m
       WHERE lower(btrim(m.name::text))=lower(btrim(j->>'team_member_name'))
       HAVING count(*)=1
     )
     ELSE NULL END AS resolved_owner
   FROM raw
 ), a AS (
   SELECT count(*) n, count(*) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) active,
    count(DISTINCT resolved_owner) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) owners,
    min(resolved_owner) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) resolved_owner_id,
    count(DISTINCT erp_order_handoff_private.normal(j->>'order_type')) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) types,
    bool_or(erp_order_handoff_private.applies(j)) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) applicable,
    bool_and(erp_order_handoff_private.applies(j) AND resolved_owner IS NOT NULL) FILTER(WHERE NOT erp_order_handoff_private.archived(j)) all_applicable,
    bool_or(erp_order_handoff_private.progressed(j)) progressed,
    bool_and(erp_order_handoff_private.normal(j->>'sv_approval') IN ('approved','rejected'))
       FILTER(WHERE NOT erp_order_handoff_private.archived(j)) reviewed,
    count(*) FILTER(WHERE NOT erp_order_handoff_private.archived(j) AND
       erp_order_handoff_private.normal(j->>'sv_approval')='approved'
       AND erp_order_handoff_private.normal(j->>'operations_approval')<>'rejected'
       AND coalesce(btrim(j->>'rejected_reason'),'')='') approved,
    -- Preserve the exact revision of previously valid explicit-ID orders.
    -- Bind any newly resolved legacy owner to the approval document.
    jsonb_agg(erp_order_handoff_private.material(j) ||
       CASE WHEN NOT erp_order_handoff_private.archived(j)
         AND nullif(btrim(j->>'team_member_id'),'') IS NULL AND resolved_owner IS NOT NULL
       THEN jsonb_build_object('legacy_owner_id',resolved_owner)
       ELSE '{}'::jsonb END ORDER BY j->>'id') document,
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
  'orderNumber',p_number,'type',h->>'order_type','owner',h->>'team_member_name','ownerId',resolved_owner_id,
  'reason',h->>'reason','priority',h->>'priority_level',
  'created',coalesce(h->>'notion_created_time',h->>'created_time',h->>'created_at'),
  'delivery',h->>'requested_delivery_date')
 FROM a
$$;
REVOKE ALL ON FUNCTION erp_order_handoff_private.source(text) FROM PUBLIC,anon,authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
