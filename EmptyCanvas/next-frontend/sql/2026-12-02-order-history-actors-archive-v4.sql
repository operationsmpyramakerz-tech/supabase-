-- Order History V4: authentic actors and transactional archive/restoration.
-- Apply after timeline V1 and before deploying the matching application patch.
-- Existing events are not overwritten. No business rows changed by installation.
BEGIN;
ALTER TABLE erp_order_history_private.operations_events
  DROP CONSTRAINT IF EXISTS operations_events_action_check;
ALTER TABLE erp_order_history_private.operations_events
  ADD CONSTRAINT operations_events_action_check CHECK (action IN (
    'created','operations_approved','operations_rejected','received','received_remaining',
    'delivery_recorded','edited','archived','restored','components_archived','components_restored',
    'stock_sent','withdrawal_created','delivery_created','technical_visit','maintenance_logged','maintenance_completed'
  ));

-- Recovery is limited to real audit records. Never use updated_at, now(),
-- the order owner, or a handoff reset as proof of an older archive action.
CREATE OR REPLACE FUNCTION erp_order_history_private.legacy_archive_v2(p_number text, p_identity jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE found_event jsonb;
BEGIN
  -- A legacy audit row must explicitly identify this order AND archive action.
  IF to_regclass('public.operation_history') IS NOT NULL THEN
    BEGIN
      EXECUTE $q$
        SELECT jsonb_build_object('at',j->>'created_at','actor',nullif(btrim(j->>'actor_name'),''))
        FROM (SELECT to_jsonb(h) j FROM public.operation_history h) a
        WHERE lower(coalesce(j->>'entity_type',''))='order'
          AND j->>'entity_label'='ORD-'||$1
          AND lower(j->>'action_key') IN ('archive','archive-order','order-archived','archived')
          AND j->>'status_code' ~ '^2[0-9][0-9]$'
          AND erp_order_history_private.safe_time(j->>'created_at') IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM public.operation_history h2
            WHERE lower(to_jsonb(h2)->>'entity_type')='order'
              AND to_jsonb(h2)->>'entity_label'='ORD-'||$1
              AND lower(to_jsonb(h2)->>'action_key') IN ('unarchive','unarchive-order','order-restored','restore','restored')
              AND to_jsonb(h2)->>'status_code' ~ '^2[0-9][0-9]$'
              AND erp_order_history_private.safe_time(to_jsonb(h2)->>'created_at')>erp_order_history_private.safe_time(j->>'created_at'))
        ORDER BY erp_order_history_private.safe_time(j->>'created_at') DESC LIMIT 1
      $q$ INTO found_event USING p_number;
      IF found_event IS NOT NULL THEN RETURN found_event; END IF;
    EXCEPTION WHEN undefined_table OR undefined_column THEN NULL;
    END;
  END IF;
  -- Optional Home lifecycle audit: only use a real changed-to-Archive event
  -- for EVERY currently saved row, with no later move out of Archive.
  IF to_regclass('public.erp_order_lifecycle_events') IS NOT NULL THEN
    BEGIN
      EXECUTE $q$
       WITH log AS (
         SELECT to_jsonb(e) j FROM public.erp_order_lifecycle_events e
         WHERE e.order_number::text=$1 AND e.row_id::text IN (SELECT v->>'id' FROM jsonb_array_elements($2) v)
       ), entries AS (
         SELECT j->>'row_id' rid, j->>'event_type' kind,
           lower(btrim(coalesce(j->>'status',''))) IN ('archive','archived') archived,
           erp_order_history_private.safe_time(j->>'occurred_at') at,
           nullif(btrim(j->>'actor_name'),'') actor, (j->>'id')::bigint seq
         FROM log
       ), preceding AS (
         SELECT *, lag(archived) OVER (PARTITION BY rid ORDER BY at, seq) prior
         FROM entries WHERE at IS NOT NULL
       ), latest AS (
         SELECT DISTINCT ON (rid) rid, archived, kind FROM preceding ORDER BY rid, at DESC, seq DESC
       ), transitions AS (
         SELECT DISTINCT ON (rid) rid, at, actor FROM preceding
         WHERE archived AND kind='changed' AND prior IS FALSE ORDER BY rid, at DESC, seq DESC
       )
       SELECT CASE WHEN count(*)=jsonb_array_length($2) AND bool_and(l.archived AND l.kind NOT IN ('deleted','renumbered'))
         THEN jsonb_build_object('at',max(t.at),'actor',CASE WHEN count(t.actor)=count(*) AND count(DISTINCT t.actor)=1 THEN min(t.actor) END)
         END
       FROM latest l JOIN transitions t USING (rid)
      $q$ INTO found_event USING p_number, p_identity;
      IF found_event IS NOT NULL THEN RETURN found_event; END IF;
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_text_representation THEN NULL;
    END;
  END IF;
  RETURN jsonb_build_object('at',NULL,'actor',NULL);
END $$;

-- Called only by trusted server after existing permission/scope checks.
-- The archive status change and actor/time log are one atomic transaction.
-- Existing opt-in atomic snapshot/quantity checks still run when enabled.
CREATE OR REPLACE FUNCTION public.erp_order_history_archive_v2(
  p_rows jsonb, p_action text, p_actor_id text, p_actor_name text,
  p_whole boolean, p_atomic_expected jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item jsonb; n text; ids text[]; total integer; changed integer; atomic_result jsonb;
  event_action text; current_all boolean;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 1000
    OR p_action IS NULL OR p_action NOT IN ('archive','unarchive') OR p_whole IS NULL
    OR p_actor_id IS NULL OR length(p_actor_id) NOT BETWEEN 1 AND 128
    OR p_actor_name IS NULL OR length(btrim(p_actor_name)) NOT BETWEEN 1 AND 160
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x
       WHERE coalesce(x->>'id','') !~ '^[0-9]+$' OR coalesce(x->>'number','') !~ '^[1-9][0-9]{0,9}$'
         OR CASE WHEN p_action='archive' THEN x->>'next' IS DISTINCT FROM 'Archive'
            ELSE NOT coalesce(x->>'next' IN ('In progress','Under Supervision'),false) END)
    OR (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(p_rows) x) <> jsonb_array_length(p_rows)
  THEN RAISE EXCEPTION 'Invalid archive history request.' USING ERRCODE='22023'; END IF;
  SELECT array_agg(x->>'id') INTO ids FROM jsonb_array_elements(p_rows) x;
  PERFORM set_config('lock_timeout','5s',true);
  LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) x
    LEFT JOIN public.orders o ON o.id::text=x->>'id'
    WHERE o.id IS NULL OR o.order_number::text IS DISTINCT FROM x->>'number'
      OR to_jsonb(o)->'team_member_id' IS DISTINCT FROM x->'owner'
      OR to_jsonb(o)->'team_member_name' IS DISTINCT FROM x->'ownerName'
      OR to_jsonb(o)->'status' IS DISTINCT FROM x->'status'
      OR to_jsonb(o)->'sv_approval' IS DISTINCT FROM x->'approval'
  ) THEN RAISE EXCEPTION 'Order snapshot changed.' USING ERRCODE='P0001'; END IF;
  IF p_whole THEN
    SELECT min(x->>'number'),count(DISTINCT x->>'number') INTO n,total FROM jsonb_array_elements(p_rows) x;
    IF total<>1 OR (SELECT count(*) FROM public.orders o WHERE o.order_number::text=n)<>cardinality(ids)
      THEN RAISE EXCEPTION 'Incomplete order selection.' USING ERRCODE='P0001'; END IF;
  END IF;
  IF p_atomic_expected IS NOT NULL AND p_atomic_expected<>'null'::jsonb THEN
    IF NOT p_whole THEN RAISE EXCEPTION 'Atomic selection must be complete.'; END IF;
    EXECUTE 'SELECT public.erp_atomic_order_action($1,$2,$3,$4)' INTO atomic_result USING n,ids,p_action,p_atomic_expected;
    IF atomic_result->>'ok' IS DISTINCT FROM 'true' OR (atomic_result->>'affected')::int IS DISTINCT FROM cardinality(ids)
      THEN RAISE EXCEPTION 'Atomic archive incomplete.' USING ERRCODE='P0001'; END IF;
    changed:=cardinality(ids);
  ELSE
    -- The legacy review restore uses different allowed status per component.
    -- Statuses are already calculated from the authorized approval snapshot.
    UPDATE public.orders o SET status=x->>'next'
      FROM jsonb_array_elements(p_rows) x WHERE o.id::text=x->>'id';
    GET DIAGNOSTICS changed=ROW_COUNT;
    IF changed<>cardinality(ids) THEN RAISE EXCEPTION 'Archive update incomplete.' USING ERRCODE='P0001'; END IF;
  END IF;
  FOR n IN SELECT DISTINCT x->>'number' FROM jsonb_array_elements(p_rows) x
    WHERE CASE WHEN p_action='archive' THEN lower(btrim(coalesce(x->>'status',''))) NOT IN ('archive','archived')
      ELSE lower(btrim(coalesce(x->>'status',''))) IN ('archive','archived') END
  LOOP
    SELECT bool_and(lower(btrim(coalesce(o.status::text,''))) IN ('archive','archived')) INTO current_all
      FROM public.orders o WHERE o.order_number::text=n;
    event_action:=CASE WHEN p_action='archive' THEN CASE WHEN current_all THEN 'archived' ELSE 'components_archived' END
      ELSE CASE WHEN EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number::text=n AND lower(btrim(coalesce(o.status::text,''))) IN ('archive','archived'))
        THEN 'components_restored' ELSE 'restored' END END;
    INSERT INTO erp_order_history_private.operations_events(order_number,action,actor_id,actor_name)
      VALUES(n,event_action,p_actor_id,btrim(p_actor_name));
  END LOOP;
  RETURN jsonb_build_object('ok',true,'affected',changed,'historyRecorded',true);
END $$;
CREATE OR REPLACE FUNCTION public.erp_order_history_read_v1(p_number text, p_identity jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH source AS (
   SELECT to_jsonb(o) j FROM public.orders o
   WHERE o.order_number::text=p_number AND p_number ~ '^[1-9][0-9]{0,9}$'
 ), source_info AS (
   SELECT count(*) n,
     jsonb_agg(jsonb_build_object('id',j->>'id','owner',btrim(coalesce(j->>'team_member_id','')))) identity,
     bool_and(lower(btrim(coalesce(j->>'status',''))) IN ('archive','archived')) fully_archived,
     CASE WHEN count(DISTINCT nullif(btrim(j->>'created_by_name'),''))=1
          AND count(nullif(btrim(j->>'created_by_name'),''))=count(*)
       THEN min(nullif(btrim(j->>'created_by_name'),'')) END explicit_creator,
     min(coalesce(erp_order_history_private.safe_time(j->>'notion_created_time'),
                  erp_order_history_private.safe_time(j->>'created_at'),
                  erp_order_history_private.safe_time(j->>'created_time'))) created
   FROM source
 ), verified AS (
   SELECT created, fully_archived, explicit_creator, identity FROM source_info
   WHERE n BETWEEN 1 AND 500 AND jsonb_typeof(p_identity)='array'
     AND identity @> p_identity AND p_identity @> identity
 ), archived_evidence AS (
   SELECT erp_order_history_private.legacy_archive_v2(p_number, identity) AS evidence
   FROM verified WHERE fully_archived
     AND NOT EXISTS (
       SELECT 1 FROM erp_order_history_private.operations_events e
       WHERE e.order_number=p_number AND e.action='archived'
         AND NOT EXISTS (
           SELECT 1 FROM erp_order_history_private.operations_events later
           WHERE later.order_number=p_number AND later.action='restored' AND later.id>e.id)
     )
 ), events AS (
   SELECT 'creation'::text id, 'created'::text action, coalesce(
     (SELECT e.actor_name FROM erp_order_history_private.operations_events e
      WHERE e.order_number=p_number AND e.action='created' ORDER BY e.id LIMIT 1),
     explicit_creator,
     (SELECT e.actor_name FROM erp_approvals_private.requests r JOIN erp_approvals_private.events e ON e.request_id=r.id
      WHERE r.subject_key='order:'||p_number AND r.action_key IN
        ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
        AND e.event_type='submitted' AND e.data->>'operation'='submit' ORDER BY e.id LIMIT 1)
   ) actor, created at, 0 rank, 0::bigint seq
   FROM verified WHERE created IS NOT NULL
   UNION ALL
   SELECT 'review-'||e.id, e.event_type, e.actor_name, e.created_at, 1, e.id
   FROM verified CROSS JOIN erp_approvals_private.requests r
   JOIN erp_approvals_private.events e ON e.request_id=r.id
   WHERE r.subject_key='order:'||p_number AND r.action_key IN
     ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
   UNION ALL
   SELECT 'handoff-'||e.id, e.event_type, coalesce(nullif(btrim(e.actor_name),''), CASE WHEN e.event_type='invalidated' THEN 'System' END), e.at, 2, e.id
   FROM verified CROSS JOIN erp_order_handoff_private.events e WHERE e.order_number=p_number
   UNION ALL
   SELECT 'operations-'||e.id, e.action, e.actor_name, e.at, 3, e.id
   FROM verified CROSS JOIN erp_order_history_private.operations_events e WHERE e.order_number=p_number AND e.action<>'created'
   UNION ALL
   SELECT 'archive-current', 'archived', evidence->>'actor', erp_order_history_private.safe_time(evidence->>'at'), 4, 0::bigint
   FROM archived_evidence
 ), latest AS (
   SELECT * FROM events ORDER BY at DESC NULLS FIRST,rank DESC,seq DESC LIMIT 502
 ), displayed AS (
   SELECT * FROM latest ORDER BY at DESC NULLS FIRST,rank DESC,seq DESC LIMIT 500
 )
 SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM verified) THEN jsonb_build_object('changed',true)
   ELSE jsonb_build_object('events',coalesce((
     SELECT jsonb_agg(jsonb_build_object('id',id,'action',action,'actor',actor,'at',at)
       ORDER BY at NULLS LAST,rank,seq) FROM displayed
   ),'[]'::jsonb),'truncated',(SELECT count(*)>500 FROM latest)) END
$$;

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
       'created','operations_approved','operations_rejected','received','received_remaining',
       'delivery_recorded','edited','archived','restored','stock_sent','withdrawal_created','delivery_created',
    'technical_visit','maintenance_logged','maintenance_completed'
     ) THEN RAISE EXCEPTION 'Invalid order history event.' USING ERRCODE='22023'; END IF;
  INSERT INTO erp_order_history_private.operations_events(order_number,action,actor_id,actor_name)
  SELECT DISTINCT n,p_action,p_actor_id,btrim(p_actor_name) FROM unnest(p_numbers) n
  WHERE EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number::text=n);
  GET DIAGNOSTICS inserted=ROW_COUNT;
  RETURN inserted;
END $$;

REVOKE ALL ON FUNCTION erp_order_history_private.legacy_archive_v2(text,jsonb),
 public.erp_order_history_archive_v2(jsonb,text,text,text,boolean,jsonb),
 public.erp_order_history_read_v1(text,jsonb), public.erp_order_history_record_v1(text[],text,text,text)
 FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.erp_order_history_archive_v2(jsonb,text,text,text,boolean,jsonb),
 public.erp_order_history_read_v1(text,jsonb), public.erp_order_history_record_v1(text[],text,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
