-- Read-only timeline over existing review/handoff events, plus append-only
-- logs for new successful Operations actions. No changes to order/status/stock.
-- Run in Supabase SQL Editor after the Orders Review and Handoff migrations.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.orders') IS NULL
    OR to_regclass('erp_approvals_private.requests') IS NULL
    OR to_regclass('erp_approvals_private.events') IS NULL
    OR to_regclass('erp_order_handoff_private.events') IS NULL THEN
    RAISE EXCEPTION 'Install Orders Review and Accounts/Warehouse Handoff before Order History.';
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS erp_order_history_private;
REVOKE ALL ON SCHEMA erp_order_history_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS erp_order_history_private.operations_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_number text NOT NULL CHECK (order_number ~ '^[1-9][0-9]{0,9}$'),
  action text NOT NULL CHECK (action IN (
    'operations_approved','operations_rejected','received','received_remaining',
    'delivery_recorded','edited','archived','restored','stock_sent','withdrawal_created','delivery_created',
    'technical_visit','maintenance_logged','maintenance_completed'
  )),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  actor_name text NOT NULL CHECK (length(btrim(actor_name)) BETWEEN 1 AND 160),
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS erp_order_history_operations_number_v1
  ON erp_order_history_private.operations_events(order_number, at, id);
ALTER TABLE erp_order_history_private.operations_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA erp_order_history_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA erp_order_history_private FROM PUBLIC, anon, authenticated, service_role;

-- Source creation time is the only legacy event reconstructed from rows;
-- unknown or malformed timestamps are omitted, never substituted with now().
CREATE OR REPLACE FUNCTION erp_order_history_private.safe_time(v text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
  IF v IS NULL OR v !~ '^\d{4}-\d{2}-\d{2}[T ]' THEN RETURN NULL; END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RETURN NULL;
END $$;

-- Server supplies the fully authorized row IDs + owner IDs from a fresh read.
-- One snapshot checks identity and loads events, preventing scope changes
-- between application authorization and the service-only history query.
CREATE OR REPLACE FUNCTION public.erp_order_history_read_v1(p_number text, p_identity jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH source AS (
   SELECT to_jsonb(o) j FROM public.orders o
   WHERE o.order_number::text=p_number AND p_number ~ '^[1-9][0-9]{0,9}$'
 ), source_info AS (
   SELECT count(*) n,
     jsonb_agg(jsonb_build_object('id',j->>'id','owner',btrim(coalesce(j->>'team_member_id','')))) identity,
     min(coalesce(erp_order_history_private.safe_time(j->>'notion_created_time'),
                  erp_order_history_private.safe_time(j->>'created_at'),
                  erp_order_history_private.safe_time(j->>'created_time'))) created
   FROM source
 ), verified AS (
   SELECT created FROM source_info
   WHERE n BETWEEN 1 AND 500 AND jsonb_typeof(p_identity)='array'
     AND identity @> p_identity AND p_identity @> identity
 ), events AS (
   SELECT 'creation'::text id, 'created'::text action, NULL::text actor, created at, 0 rank, 0::bigint seq
   FROM verified WHERE created IS NOT NULL
   UNION ALL
   SELECT 'review-'||e.id, e.event_type, e.actor_name, e.created_at, 1, e.id
   FROM verified CROSS JOIN erp_approvals_private.requests r
   JOIN erp_approvals_private.events e ON e.request_id=r.id
   WHERE r.subject_key='order:'||p_number AND r.action_key IN
     ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
   UNION ALL
   SELECT 'handoff-'||e.id, e.event_type, nullif(btrim(e.actor_name),''), e.at, 2, e.id
   FROM verified CROSS JOIN erp_order_handoff_private.events e WHERE e.order_number=p_number
   UNION ALL
   SELECT 'operations-'||e.id, e.action, e.actor_name, e.at, 3, e.id
   FROM verified CROSS JOIN erp_order_history_private.operations_events e WHERE e.order_number=p_number
 ), latest AS (
   SELECT * FROM events ORDER BY at DESC,rank DESC,seq DESC LIMIT 502
 ), displayed AS (
   SELECT * FROM latest ORDER BY at DESC,rank DESC,seq DESC LIMIT 500
 )
 SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM verified) THEN jsonb_build_object('changed',true)
   ELSE jsonb_build_object('events',coalesce((
     SELECT jsonb_agg(jsonb_build_object('id',id,'action',action,'actor',actor,'at',at)
       ORDER BY at,rank,seq) FROM displayed
   ),'[]'::jsonb),'truncated',(SELECT count(*)>500 FROM latest)) END
$$;

-- Only a trusted server can write; identity never originates in the browser.
CREATE OR REPLACE FUNCTION public.erp_order_history_record_v1(
  p_numbers text[], p_action text, p_actor_id text, p_actor_name text
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE inserted integer;
BEGIN
  IF coalesce(cardinality(p_numbers),0) NOT BETWEEN 1 AND 500
     OR EXISTS (SELECT 1 FROM unnest(p_numbers) n WHERE n IS NULL OR n !~ '^[1-9][0-9]{0,9}$')
     OR p_actor_id IS NULL OR length(p_actor_id) NOT BETWEEN 1 AND 128
     OR p_actor_name IS NULL OR length(btrim(p_actor_name)) NOT BETWEEN 1 AND 160
     OR p_action IS NULL OR p_action NOT IN (
       'operations_approved','operations_rejected','received','received_remaining',
       'delivery_recorded','edited','archived','restored','stock_sent','withdrawal_created','delivery_created',
    'technical_visit','maintenance_logged','maintenance_completed'
     ) THEN RAISE EXCEPTION 'Invalid order history event.' USING ERRCODE='22023'; END IF;
  INSERT INTO erp_order_history_private.operations_events(order_number,action,actor_id,actor_name)
  SELECT DISTINCT n,p_action,p_actor_id,btrim(p_actor_name) FROM unnest(p_numbers) n
  WHERE EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number::text=n);
  GET DIAGNOSTICS inserted=ROW_COUNT;
  RETURN inserted;
END $$;

REVOKE ALL ON FUNCTION erp_order_history_private.safe_time(text),
  public.erp_order_history_read_v1(text,jsonb),
  public.erp_order_history_record_v1(text[],text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.erp_order_history_read_v1(text,jsonb),
  public.erp_order_history_record_v1(text[],text,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
