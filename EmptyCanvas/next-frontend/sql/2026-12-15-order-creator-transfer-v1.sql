-- Transfer a whole order without detaching it from signature approval.
-- Applies no changes to existing orders when installed.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('erp_approvals_private.review_current_v1(text)') IS NULL
    OR to_regprocedure('public.erp_approval_start_v1(text,text,text,text,text,jsonb,jsonb,text,text)') IS NULL THEN
   RAISE EXCEPTION 'Install Orders Review Sign & Approve and the Approval Engine first.';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.erp_operations_transfer_creator_v1(
 p_number text, p_ids text[], p_old_owner text, p_old_name text, p_target text, p_actor text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 r erp_approvals_private.requests%ROWTYPE;
 source jsonb; result jsonb; selected_ids text[]; owners_match boolean;
 target_name text; actor_name text; eligible int; required_count int; affected int;
 replacement public.orders%ROWTYPE;
BEGIN
 IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$' AND p_target ~ '^[A-Za-z0-9_-]{1,128}$'
    AND p_actor ~ '^[A-Za-z0-9_-]{1,128}$' AND cardinality(p_ids) BETWEEN 1 AND 999,false)
    OR EXISTS(SELECT 1 FROM unnest(p_ids) AS x(id) WHERE id IS NULL OR id !~ '^[0-9]+$') THEN
   RAISE EXCEPTION 'Invalid order or user selection.' USING ERRCODE='22023';
 END IF;
 -- Same source and review locks as signature decisions. Every owner change
 -- is conditional on an exact, server-authorized component and owner snapshot.
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM erp_approvals_private.review_lock_v1(p_number);
 SELECT array_agg(o.id::text),bool_and(coalesce(btrim(o.team_member_id::text),'')=coalesce(p_old_owner,'')
     AND coalesce(btrim(o.team_member_name::text),'')=coalesce(p_old_name,''))
 INTO selected_ids,owners_match
 FROM public.orders o WHERE o.order_number::text=p_number;
 IF coalesce(cardinality(selected_ids),0)<>cardinality(p_ids)
    OR NOT coalesce(selected_ids @> p_ids AND p_ids @> selected_ids AND owners_match,false) THEN
   RAISE EXCEPTION 'The order or its owner changed. Reopen the order and try again.' USING ERRCODE='23514';
 END IF;
 -- The server also enforces page access and per-page row visibility before
 -- calling this service-role-only RPC. Recheck the explicit Edit grant here.
 SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160) INTO actor_name
 FROM public.team_members m JOIN public.erp_member_feature_profiles p ON p.team_member_id=m.id::text
 JOIN public.erp_member_feature_grants g ON g.team_member_id=m.id::text
 WHERE m.id::text=p_actor AND coalesce(to_jsonb(m)->>'is_active','true')<>'false'
   AND p.enabled AND g.permission_key='orders.operations.edit' AND g.is_allowed FOR SHARE OF m,p,g;
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Edit Operations Orders access is required.' USING ERRCODE='42501'; END IF;
 SELECT nullif(btrim(m.name::text),'') INTO target_name FROM public.team_members m
 WHERE m.id::text=p_target AND coalesce(to_jsonb(m)->>'is_active','true')<>'false' FOR SHARE OF m;
 IF target_name IS NULL THEN RAISE EXCEPTION 'The selected user is no longer active.' USING ERRCODE='23514'; END IF;
 IF p_old_owner=p_target AND p_old_name=target_name THEN
   RETURN jsonb_build_object('ok',true,'changed',false,'creator',jsonb_build_object('id',p_target,'name',target_name));
 END IF;

 r:=erp_approvals_private.review_current_v1(p_number);
 IF r.id IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('erp-approval-subject:'||r.action_key||':'||r.subject_key,0));
   r:=erp_approvals_private.review_current_v1(p_number);
   IF r.id IS NULL THEN RAISE EXCEPTION 'The approval changed. Reopen the order and try again.' USING ERRCODE='23514'; END IF;
   source:=erp_approvals_private.review_source_v1(p_number);
   IF r.action_key<>'orders.review.request_products' OR r.status<>'pending'
      OR r.owner_member_id IS DISTINCT FROM p_old_owner
      OR source->>'action' IS DISTINCT FROM r.action_key
      OR source->>'valid' IS DISTINCT FROM 'true' OR source->>'pending' IS DISTINCT FROM 'true'
      OR (source->>'active')::int IS DISTINCT FROM cardinality(selected_ids)
      OR source->'document' IS DISTINCT FROM r.document_snapshot
      OR EXISTS(SELECT 1 FROM erp_approvals_private.decisions d
         JOIN erp_approvals_private.requests h ON h.id=d.request_id
         WHERE h.action_key=r.action_key AND h.subject_key=r.subject_key) THEN
     RAISE EXCEPTION 'This approval-bound order cannot change owner after a decision, signature or fulfillment, or while returned for revision.' USING ERRCODE='23514';
   END IF;

   -- Preserve the exact saved policy. Do not leave sequential or parallel
   -- approval waiting on a reviewer who cannot review the new owner's orders.
   SELECT count(*),count(*) FILTER (WHERE EXISTS(SELECT 1 FROM public.team_member_sv_schools j
       WHERE j.team_member_id::text=a.member_id AND j.visible_team_member_id::text=p_target)
     AND erp_approvals_private.review_grants_v1(a.member_id,
       ARRAY['orders.review.view','orders.review.view_details','orders.review.approve','orders.review.bulk_approve']))
   INTO required_count,eligible FROM erp_approvals_private.assignments a WHERE a.request_id=r.id;
   IF eligible=0 OR (r.workflow_mode<>'single' AND eligible<>required_count) THEN
     RAISE EXCEPTION 'The assigned approvers cannot review orders for the selected user. Check Orders Review access in Users Center.' USING ERRCODE='23514';
   END IF;

   -- The old unsigned cycle is temporarily hidden from the normal identity
   -- guard, only inside this locked transaction. It is reattached below so
   -- the approval engine can retire it with the usual immutable history.
   UPDATE erp_approvals_private.requests SET superseded_at=clock_timestamp() WHERE id=r.id;
 END IF;

 replacement:=jsonb_populate_record(NULL::public.orders,
   jsonb_build_object('team_member_id',p_target,'team_member_name',target_name));
 UPDATE public.orders SET team_member_id=replacement.team_member_id,team_member_name=replacement.team_member_name
 WHERE order_number::text=p_number;
 GET DIAGNOSTICS affected = ROW_COUNT;
 IF affected<>cardinality(selected_ids) OR EXISTS(SELECT 1 FROM public.orders o
   WHERE o.order_number::text=p_number AND (o.team_member_id::text IS DISTINCT FROM p_target
      OR btrim(o.team_member_name::text) IS DISTINCT FROM target_name)) THEN
   RAISE EXCEPTION 'The new owner could not be saved on the whole order.' USING ERRCODE='23514';
 END IF;

 IF r.id IS NOT NULL THEN
   UPDATE erp_approvals_private.requests SET superseded_at=NULL WHERE id=r.id;
   source:=erp_approvals_private.review_source_v1(p_number);
   IF source->>'valid' IS DISTINCT FROM 'true' OR source->>'pending' IS DISTINCT FROM 'true'
      OR source->>'owner' IS DISTINCT FROM p_target OR source->>'action' IS DISTINCT FROM r.action_key THEN
     RAISE EXCEPTION 'Unable to rebuild approval for the new owner.' USING ERRCODE='23514';
   END IF;
   result:=public.erp_approval_start_v1(r.action_key,r.subject_key,p_target,p_actor,actor_name,
       source->'document',r.workflow_snapshot,r.id::text,'reconcile');
   IF result->>'ok' IS DISTINCT FROM 'true' OR result->>'created' IS DISTINCT FROM 'true' THEN
     RAISE EXCEPTION 'Unable to rebuild approval for the new owner.' USING ERRCODE='23514';
   END IF;
 END IF;
 RETURN jsonb_build_object('ok',true,'changed',true,'creator',jsonb_build_object('id',p_target,'name',target_name));
END $$;

REVOKE ALL ON FUNCTION public.erp_operations_transfer_creator_v1(text,text[],text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.erp_operations_transfer_creator_v1(text,text[],text,text,text,text) TO service_role;

COMMIT;
