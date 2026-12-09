-- Operations pickup evidence is separate from delivery receipts and signed order content.
-- Install after Warehouse Partial Preparation and Operations Linked Receipts V423.
BEGIN;
DO $$ BEGIN
 IF to_regprocedure('public.erp_order_handoff_receive_v2(text,jsonb,text,text,text,text)') IS NULL
    OR to_regprocedure('public.operations_receive_remaining_v423(jsonb,text,text,text,boolean)') IS NULL THEN
   RAISE EXCEPTION 'Install Warehouse Partial Preparation and Operations Linked Receipts V423 first.';
 END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS erp_pickup_private;
REVOKE ALL ON SCHEMA erp_pickup_private FROM PUBLIC,anon,authenticated;
CREATE TABLE IF NOT EXISTS erp_pickup_private.receipts (
 request_id uuid PRIMARY KEY,
 order_number text NOT NULL,
 actor_id text NOT NULL,
 actor_name text NOT NULL,
 intent jsonb NOT NULL,
 row_notes jsonb NOT NULL,
 photos jsonb NOT NULL,
 result jsonb NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE erp_pickup_private.receipts FROM PUBLIC,anon,authenticated;
CREATE INDEX IF NOT EXISTS erp_pickup_receipt_rows_idx ON erp_pickup_private.receipts USING gin(row_notes);

CREATE OR REPLACE FUNCTION public.erp_operations_pickup_evidence_v1(
 p_request uuid,p_actor text,p_name text,p_number text,p_mode text,p_ids text[],p_qty jsonb,p_previous jsonb,p_notes jsonb,
 p_photos jsonb,p_revision text,p_legacy boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $body$
DECLARE prior erp_pickup_private.receipts%ROWTYPE; intent jsonb; notes jsonb:='{}'; result jsonb; part jsonb;
 pair record; o public.orders%ROWTYPE; row_id text; new_id text; n numeric; old_qty numeric; base numeric; kind text;
 row_status text; split_from text[]:=ARRAY[]::text[]; split_index int:=0; qty_count int:=0; has_new boolean:=false;
 reconciled jsonb:='[]'; received_count int:=0;
BEGIN
 IF p_request IS NULL OR NOT coalesce(p_number~'^[1-9][0-9]{0,9}$',false)
    OR nullif(trim(p_actor),'') IS NULL OR length(p_actor)>200 OR nullif(trim(p_name),'') IS NULL OR length(p_name)>160
    OR coalesce(p_mode,'') NOT IN ('initial','prepared','remaining')
    OR coalesce(cardinality(p_ids),0) NOT BETWEEN 1 AND 500
    OR EXISTS(SELECT FROM unnest(p_ids) i WHERE i IS NULL OR i !~ '^[1-9][0-9]{0,19}$')
    OR cardinality(p_ids)<>(SELECT count(DISTINCT i) FROM unnest(p_ids) i)
    OR jsonb_typeof(p_qty) IS DISTINCT FROM 'object' OR p_qty='{}' OR length(p_qty::text)>60000
    OR jsonb_typeof(p_previous) IS DISTINCT FROM 'object' OR length(p_previous::text)>60000
    OR jsonb_typeof(p_notes) IS DISTINCT FROM 'object' OR length(p_notes::text)>120000
    OR jsonb_typeof(p_photos) IS DISTINCT FROM 'array' OR length(p_photos::text)>12000 THEN
   RAISE EXCEPTION 'Invalid pickup evidence.' USING ERRCODE='22023';
 END IF;
 IF jsonb_array_length(p_photos) NOT BETWEEN 1 AND 5 OR EXISTS
   (SELECT FROM jsonb_array_elements(p_photos) f WHERE jsonb_typeof(f) IS DISTINCT FROM 'object'
     OR coalesce(f->>'url','') !~ '^https://[^[:space:]]+/operations-pickup-receipts/[a-f0-9-]+\.(png|jpg|webp)$'
     OR coalesce(length(f->>'name'),0) NOT BETWEEN 1 AND 120) THEN
   RAISE EXCEPTION 'One to five stored pickup photos are required.' USING ERRCODE='22023';
 END IF;
 IF EXISTS(SELECT FROM jsonb_each(p_notes) e WHERE NOT(e.key=ANY(p_ids))
    OR jsonb_typeof(e.value)<>'string' OR length(trim(e.value#>>'{}')) NOT BETWEEN 1 AND 1000) THEN
   RAISE EXCEPTION 'Invalid component issue.' USING ERRCODE='22023';
 END IF;
 -- Serialize with Warehouse and the approval engine before entering existing receipt functions.
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
 intent:=jsonb_build_object('mode',p_mode,'ids',(SELECT jsonb_agg(i ORDER BY i) FROM unnest(p_ids) i),
   'qty',p_qty,'previous',p_previous,'notes',p_notes,'revision',p_revision,'legacy',coalesce(p_legacy,false));
 SELECT * INTO prior FROM erp_pickup_private.receipts WHERE request_id=p_request;
 IF FOUND THEN
   IF prior.order_number<>p_number OR prior.actor_id<>p_actor OR prior.intent<>intent THEN
     RAISE EXCEPTION 'This confirmation already belongs to another receipt. Reopen the order.' USING ERRCODE='22023';
   END IF;
   RETURN prior.result||jsonb_build_object('alreadyCommitted',true);
 END IF;

 FOREACH row_id IN ARRAY p_ids LOOP
   SELECT * INTO o FROM public.orders WHERE id::text=row_id AND order_number::text=p_number FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'A component changed or no longer belongs to this order.' USING ERRCODE='22023'; END IF;
   kind:=erp_order_handoff_private.normal(o.order_type::text);
   IF kind NOT IN ('requestproducts','withdrawproducts') OR (kind<>'requestproducts' AND p_notes ? row_id)
      OR (p_mode='remaining' AND kind<>'requestproducts')
      OR erp_order_handoff_private.normal(o.sv_approval::text)='rejected'
      OR erp_order_handoff_private.normal(o.operations_approval::text)='rejected'
      OR nullif(trim(o.rejected_reason),'') IS NOT NULL THEN
     RAISE EXCEPTION 'Order type or approval does not allow this pickup.' USING ERRCODE='22023';
   END IF;
 END LOOP;
 FOR pair IN SELECT key,value FROM jsonb_each(p_qty) ORDER BY key LOOP
   IF NOT(pair.key=ANY(p_ids)) OR jsonb_typeof(pair.value)<>'number' THEN
     RAISE EXCEPTION 'Quantity is outside the selected components.' USING ERRCODE='22023';
   END IF;
   n:=(pair.value#>>'{}')::numeric;
   IF abs(n)>1000000000 OR n<>round(n,6) OR (p_mode<>'initial' AND n<=0) THEN
     RAISE EXCEPTION 'Invalid pickup quantity.' USING ERRCODE='22023';
   END IF;
   qty_count:=qty_count+1;
   SELECT * INTO o FROM public.orders WHERE id::text=pair.key AND order_number::text=p_number;
   row_status:=erp_order_handoff_private.normal(o.status::text);
   IF p_mode<>'prepared' AND (jsonb_typeof(p_previous->pair.key) IS DISTINCT FROM 'number'
     OR (p_previous->>pair.key)::numeric<>round(coalesce(o.quantity_received_by_operations,0),6)) THEN
     RAISE EXCEPTION 'Received quantities changed. Reopen the order before confirming.' USING ERRCODE='22023';
   END IF;
   IF p_mode='initial' THEN
     IF row_status NOT IN ('inprogress','approved','shipped','shipping','ontheway','delivering','prepared') THEN
       RAISE EXCEPTION 'Order is not ready for Operations pickup.' USING ERRCODE='22023';
     END IF;
     base:=round(coalesce(o.quantity_edited_by_supervisor,o.quantity_requested,o.quantity_progress,0),6);
     old_qty:=round(coalesce(o.quantity_received_by_operations,0),6);
     IF n NOT BETWEEN least(0,base) AND greatest(0,base)
        OR abs(n)<abs(old_qty) OR (old_qty<>0 AND sign(n)<>sign(old_qty)) THEN
       RAISE EXCEPTION 'Receipt exceeds the requested quantity or the order changed.' USING ERRCODE='22023';
     END IF;
     IF abs(n)>abs(old_qty) THEN has_new:=true; received_count:=received_count+1; notes:=notes||jsonb_build_object(pair.key,p_notes->pair.key); END IF;
     UPDATE public.orders SET status='Shipped',quantity_received_by_operations=n,quantity_remaining=base-n,
       person_received_by_operations=p_name WHERE id=o.id;
   ELSIF p_mode='remaining' THEN
     part:=public.operations_receive_remaining_v423(jsonb_build_object(pair.key,n),p_name,NULL,NULL,coalesce(p_legacy,false));
     new_id:=coalesce(part->'newRowIds'->>0,pair.key);
     notes:=notes||jsonb_build_object(new_id,p_notes->pair.key);
     reconciled:=reconciled||coalesce(part->'reconciledLegacyIds','[]'::jsonb);
   ELSE
     IF row_status IN ('arrived','delivered','received') THEN split_from:=array_append(split_from,pair.key);
     ELSE notes:=notes||jsonb_build_object(pair.key,p_notes->pair.key); END IF;
   END IF;
 END LOOP;
 IF p_mode='initial' AND (qty_count<>cardinality(p_ids) OR NOT has_new) THEN
   RAISE EXCEPTION 'Enter a newly received quantity. If this was already confirmed, reopen the order.' USING ERRCODE='22023';
 END IF;
 IF p_mode='prepared' THEN
   part:=public.erp_order_handoff_receive_v2(p_number,p_qty,p_name,NULL,NULL,p_revision);
   IF part->>'success' IS DISTINCT FROM 'true'
     OR jsonb_array_length(part->'newRowIds') IS DISTINCT FROM cardinality(split_from) THEN
     RAISE EXCEPTION 'Could not verify the receipt batch.' USING ERRCODE='22023';
   END IF;
   FOREACH row_id IN ARRAY split_from LOOP
     new_id:=part->'newRowIds'->>split_index;
     notes:=notes||jsonb_build_object(new_id,p_notes->row_id);
     split_index:=split_index+1;
   END LOOP;
 END IF;
 -- An issue may explain why no units were received; keep it on that component.
 FOR pair IN SELECT key,value FROM jsonb_each(p_notes) LOOP
   IF NOT(p_qty ? pair.key) OR (p_mode='initial' AND NOT(notes ? pair.key)) THEN
     notes:=notes||jsonb_build_object(pair.key,pair.value);
   END IF;
 END LOOP;
 result:=jsonb_build_object('success',true,'receivedCount',CASE WHEN p_mode='initial' THEN received_count ELSE qty_count END,'reconciledLegacyIds',reconciled);
 INSERT INTO erp_pickup_private.receipts(request_id,order_number,actor_id,actor_name,intent,row_notes,photos,result)
 VALUES(p_request,p_number,p_actor,p_name,intent,notes,p_photos,result);
 RETURN result;
END $body$;

CREATE OR REPLACE FUNCTION public.erp_operations_pickup_history_v1(p_ids text[],p_with_photos boolean)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $body$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',r.request_id,'orderNumber',r.order_number,'at',r.recorded_at,'actor',r.actor_name,'notes',
   (SELECT jsonb_object_agg(key,value) FROM jsonb_each(r.row_notes) WHERE key=ANY(p_ids) AND jsonb_typeof(value)='string'),
   'photos',CASE WHEN p_with_photos IS TRUE THEN r.photos ELSE '[]'::jsonb END
 ) ORDER BY r.recorded_at DESC,r.request_id),'[]'::jsonb)
 FROM erp_pickup_private.receipts r
 WHERE cardinality(p_ids) BETWEEN 1 AND 500 AND r.row_notes ?| p_ids
 AND EXISTS(SELECT FROM public.orders o WHERE o.id::text=ANY(p_ids) AND o.order_number::text=r.order_number AND r.row_notes ? o.id::text)
$body$;
REVOKE ALL ON FUNCTION public.erp_operations_pickup_evidence_v1(uuid,text,text,text,text,text[],jsonb,jsonb,jsonb,jsonb,text,boolean),
 public.erp_operations_pickup_history_v1(text[],boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_operations_pickup_evidence_v1(uuid,text,text,text,text,text[],jsonb,jsonb,jsonb,jsonb,text,boolean),
 public.erp_operations_pickup_history_v1(text[],boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
