-- Orders Review: one owner, one returned approval cycle, one successful save.
-- Run before deploying the accompanying frontend update. No data backfill.
BEGIN;
DO $$ BEGIN
 IF to_regprocedure('erp_approvals_private.review_current_v1(text)') IS NULL
 OR to_regclass('public.erp_order_supervision_notification_events') IS NULL
 OR to_regclass('public.product_addition_requests') IS NULL THEN
   RAISE EXCEPTION 'Install Orders Review Sign & Approve, V464 notifications and product addition requests first.';
 END IF;
END $$;

-- This is an order-level capability, never a change to the member's global grants.
CREATE OR REPLACE FUNCTION erp_approvals_private.revision_owner_view_v1(p_actor text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public.team_members m WHERE m.id::text=p_actor
   AND coalesce(to_jsonb(m)->>'is_active','true')<>'false')
 AND EXISTS(SELECT 1 FROM public.erp_member_feature_profiles p WHERE p.team_member_id=p_actor AND p.enabled)
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['orders.my.view','orders.my.view_details','orders.shopping.view']) k
   WHERE NOT EXISTS(SELECT 1 FROM public.erp_member_feature_grants g
     WHERE g.team_member_id=p_actor AND g.permission_key=k AND g.is_allowed
       AND g.data_scope IN ('own','team','all')))
$$;

CREATE OR REPLACE FUNCTION public.erp_order_revision_access_v1(p_actor text,p_ids text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n text; r erp_approvals_private.requests%ROWTYPE; s jsonb; ids text[]; baseline jsonb;
BEGIN
 IF p_actor IS NULL OR coalesce(cardinality(p_ids),0) NOT BETWEEN 1 AND 500 THEN
   RETURN jsonb_build_object('returned',false,'canEdit',false);
 END IF;
 SELECT min(o.order_number::text) INTO n FROM public.orders o WHERE o.id::text=ANY(p_ids)
   AND (erp_approvals_private.review_current_v1(o.order_number::text)).status='returned';
 IF n IS NULL THEN RETURN jsonb_build_object('returned',false,'canEdit',false); END IF;
 r:=erp_approvals_private.review_current_v1(n);
 s:=erp_approvals_private.review_source_v1(n);
 SELECT array_agg(o.id::text ORDER BY o.id::text),jsonb_agg(to_jsonb(o) ORDER BY o.id::text)
 INTO ids,baseline FROM public.orders o WHERE o.order_number::text=n
   AND NOT erp_approvals_private.review_archived_v1(o.status::text);
 IF r.status IS DISTINCT FROM 'returned' OR r.owner_member_id IS DISTINCT FROM p_actor
   OR (s->>'valid')::boolean IS NOT TRUE OR s->>'owner' IS DISTINCT FROM p_actor
   OR s->>'action' IS DISTINCT FROM r.action_key OR (s->>'pending')::boolean IS NOT TRUE
   OR coalesce(cardinality(ids),0)<>cardinality(p_ids)
   OR NOT coalesce(ids @> p_ids AND p_ids @> ids,false)
   OR NOT erp_approvals_private.revision_owner_view_v1(p_actor)
 THEN RETURN jsonb_build_object('returned',true,'canEdit',false); END IF;
 RETURN jsonb_build_object('returned',true,'canEdit',true,'requestId',r.id::text,
   'orderNumber',n,'revision',erp_approvals_private.revision_v1(p_actor,baseline));
END $$;

-- Block older ordinary edit sessions and other writers from changing returned
-- material outside the one atomic revision transaction. Independent archive/
-- delete permissions and their existing guards are not widened.
CREATE OR REPLACE FUNCTION erp_approvals_private.revision_edit_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_approvals_private.requests%ROWTYPE;
BEGIN
 r:=erp_approvals_private.review_current_v1(NEW.order_number::text);
 IF r.status='returned' AND current_setting('erp.order_revision_request',true) IS DISTINCT FROM r.id::text THEN
   -- The separate authorized catalog-review workflow may finish linking an
   -- already approved component while its order is returned. Its material
   -- change invalidates the owner's prior draft baseline, not their grant.
   IF TG_OP='UPDATE' AND OLD.product_id IS NULL AND NEW.product_id IS NOT NULL
     AND (erp_approvals_private.review_material_v1(to_jsonb(NEW))-ARRAY['product_id','product_name','product_url','unit_price','product_tag'])
       = (erp_approvals_private.review_material_v1(to_jsonb(OLD))-ARRAY['product_id','product_name','product_url','unit_price','product_tag'])
     AND EXISTS(SELECT 1 FROM public.product_addition_requests q WHERE q.order_row_id=OLD.id::text
       AND q.status='approved' AND q.approved_product_id=NEW.product_id::text) THEN RETURN NEW; END IF;
   IF TG_OP='INSERT' OR erp_approvals_private.review_material_v1(to_jsonb(NEW))
       IS DISTINCT FROM erp_approvals_private.review_material_v1(to_jsonb(OLD)) THEN
     RAISE EXCEPTION 'Order returned for revision. Reopen it and submit the revised order as its owner.';
   END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS erp_order_revision_edit_guard_v1 ON public.orders;
CREATE TRIGGER erp_order_revision_edit_guard_v1 BEFORE INSERT OR UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION erp_approvals_private.revision_edit_guard_v1();

-- All changes, including newly requested components, archived removals, and
-- the new approval cycle commit together. Only the server constructs patches
-- from its trusted product catalog, not from arbitrary client-supplied fields.
CREATE OR REPLACE FUNCTION public.erp_order_revision_submit_v1(
 p_actor text,p_actor_name text,p_ids text[],p_request text,p_revision text,
 p_changes jsonb,p_removed text[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a jsonb; r erp_approvals_private.requests%ROWTYPE; s jsonb; n text; entry jsonb;
 base public.orders%ROWTYPE; v public.orders%ROWTYPE; saved public.orders%ROWTYPE;
 custom public.product_addition_requests%ROWTYPE; all_ids text[]; output jsonb:='[]'::jsonb;
 result jsonb; selected_id text; patch jsonb;
BEGIN
 IF NOT erp_approvals_private.valid_actor_v1(p_actor,p_actor_name)
   OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array'
   OR NOT coalesce(jsonb_array_length(p_changes) BETWEEN 1 AND 150,false)
   OR p_removed IS NULL THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
 a:=public.erp_order_revision_access_v1(p_actor,p_ids);
 IF (a->>'canEdit')::boolean IS NOT TRUE OR a->>'requestId' IS DISTINCT FROM p_request
   OR a->>'revision' IS DISTINCT FROM p_revision THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
 n:=a->>'orderNumber';
 PERFORM erp_approvals_private.review_lock_v1(n);
 r:=erp_approvals_private.review_current_v1(n);
 SELECT array_agg(x) INTO all_ids FROM (
   SELECT e->>'rowId' AS x FROM jsonb_array_elements(p_changes) e WHERE nullif(e->>'rowId','') IS NOT NULL
   UNION ALL SELECT unnest(p_removed)
 ) q;
 IF coalesce(cardinality(all_ids),0)<>cardinality(p_ids)
   OR NOT coalesce(all_ids @> p_ids AND p_ids @> all_ids,false)
   OR (SELECT count(DISTINCT x) FROM unnest(all_ids) x)<>cardinality(p_ids)
 THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 SELECT * INTO base FROM public.orders WHERE order_number::text=n AND id::text=ANY(p_ids) ORDER BY id LIMIT 1;
 PERFORM set_config('erp.order_revision_request',r.id::text,true);
 FOR entry IN SELECT e FROM jsonb_array_elements(p_changes) e LOOP
   selected_id:=nullif(entry->>'rowId','');
   patch:=entry->'patch';
   IF jsonb_typeof(patch) IS DISTINCT FROM 'object'
     OR patch-ARRAY['reason','priority_level','requested_delivery_date','product_id','product_name','product_url','unit_price',
       'product_tag','kit_tag','quantity_requested','issue_description']<>'{}'::jsonb
   THEN RAISE EXCEPTION 'Invalid revision patch.'; END IF;
   IF selected_id IS NOT NULL THEN
     SELECT * INTO saved FROM public.orders WHERE id::text=selected_id AND order_number::text=n;
     IF NOT FOUND THEN RAISE EXCEPTION 'Order changed during revision.'; END IF;
     v:=jsonb_populate_record(saved,patch);
     UPDATE public.orders SET reason=v.reason,priority_level=v.priority_level,requested_delivery_date=v.requested_delivery_date,
       product_id=v.product_id,product_name=v.product_name,product_url=v.product_url,unit_price=v.unit_price,
       product_tag=v.product_tag,kit_tag=v.kit_tag,issue_description=v.issue_description,
       quantity_requested=v.quantity_requested,quantity_progress=v.quantity_requested,quantity_remaining=v.quantity_requested,
       quantity_edited_by_supervisor=NULL,quantity_received_by_operations=0,
       status='Under Supervision',sv_approval=NULL,rejected_reason=NULL,supervisor=NULL
     WHERE id=saved.id RETURNING * INTO saved;
     IF entry->'customRequest' IS NOT NULL AND entry->'customRequest'<>'null'::jsonb THEN RAISE EXCEPTION 'Cannot replace an existing catalog request.'; END IF;
   ELSE
     v:=jsonb_populate_record(NULL::public.orders,patch);
     INSERT INTO public.orders(order_number,order_type,team_member_id,team_member_name,notion_created_time,
       reason,priority_level,requested_delivery_date,product_id,product_name,product_url,unit_price,product_tag,kit_tag,
       issue_description,quantity_requested,quantity_progress,quantity_remaining,quantity_received_by_operations,status,sv_approval)
     VALUES(base.order_number,base.order_type,base.team_member_id,base.team_member_name,base.notion_created_time,
       v.reason,v.priority_level,v.requested_delivery_date,v.product_id,v.product_name,v.product_url,v.unit_price,v.product_tag,v.kit_tag,
       v.issue_description,v.quantity_requested,v.quantity_requested,v.quantity_requested,0,'Under Supervision',NULL)
     RETURNING * INTO saved;
     IF entry->'customRequest' IS NOT NULL AND entry->'customRequest'<>'null'::jsonb THEN
       custom:=jsonb_populate_record(NULL::public.product_addition_requests,entry->'customRequest');
       INSERT INTO public.product_addition_requests(name,id_code,unit_price,unit,tag,url,image_url,quantity,
         order_row_id,order_number,requested_by_id,requested_by_name,status)
       VALUES(custom.name,custom.id_code,custom.unit_price,custom.unit,custom.tag,custom.url,custom.image_url,custom.quantity,
         saved.id::text,n::bigint,p_actor,p_actor_name,'pending');
     END IF;
   END IF;
   output:=output||jsonb_build_array(jsonb_build_object('orderPageId',saved.id::text,'productId',saved.product_id::text,'orderId','ORD-'||n));
 END LOOP;
 UPDATE public.orders SET status='Archive' WHERE order_number::text=n AND id::text=ANY(p_removed);
 s:=erp_approvals_private.review_source_v1(n);
 IF (s->>'valid')::boolean IS NOT TRUE OR (s->>'pending')::boolean IS NOT TRUE OR (s->>'active')::int<1
   OR s->>'owner' IS DISTINCT FROM p_actor OR s->>'action' IS DISTINCT FROM r.action_key THEN
   RAISE EXCEPTION 'Invalid revised order; no changes were saved.';
 END IF;
 result:=public.erp_approval_start_v1(r.action_key,r.subject_key,r.owner_member_id,p_actor,p_actor_name,s->'document',
   r.workflow_snapshot,r.id::text,'submit');
 IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Unable to resubmit approval (%).',result->>'code'; END IF;
 PERFORM set_config('erp.order_revision_request','',true);
 RETURN jsonb_build_object('ok',true,'orderNumber',n,'orderItems',output);
END $$;

-- Use the existing durable leased notification worker; each return decision
-- has its own key. The transaction queues exactly one email, even on retries.
ALTER TABLE public.erp_order_supervision_notification_events ADD COLUMN IF NOT EXISTS revision_request_id text;
CREATE OR REPLACE FUNCTION erp_approvals_private.revision_notice_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n text; slug text; reason text; row_ids text[];
BEGIN
 IF NEW.status<>'returned' OR OLD.status IS NOT DISTINCT FROM NEW.status OR NEW.subject_key !~ '^order:[1-9][0-9]{0,9}$' THEN RETURN NEW; END IF;
 slug:=CASE NEW.action_key WHEN 'orders.review.request_products' THEN 'request-products'
   WHEN 'orders.review.withdraw_products' THEN 'withdraw-products'
   WHEN 'orders.review.request_maintenance' THEN 'request-maintenance' ELSE NULL END;
 IF slug IS NULL THEN RETURN NEW; END IF;
 n:=split_part(NEW.subject_key,':',2);
 SELECT array_agg(o.id::text ORDER BY o.id::text) INTO row_ids FROM public.orders o
  WHERE o.order_number::text=n AND o.team_member_id::text=NEW.owner_member_id
   AND NOT erp_approvals_private.review_archived_v1(o.status::text);
 IF coalesce(cardinality(row_ids),0)=0 THEN RETURN NEW; END IF;
 SELECT d.reason INTO reason FROM erp_approvals_private.decisions d WHERE d.request_id=NEW.id AND d.decision='return' ORDER BY d.id DESC LIMIT 1;
 INSERT INTO public.erp_order_supervision_notification_events(id,recipient_id,owner_id,order_number,source_row_ids,category,
    title,body,url,next_attempt_at,in_app_done,push_done,revision_request_id)
 VALUES('order-revision:'||NEW.id::text,NEW.owner_member_id,NEW.owner_member_id,n,row_ids,'orders',
    'ORD-'||n||' returned for revision',
    'Your order was returned for revision. Reason: '||left(coalesce(reason,'Please review your order.'),700)||
      '. Open My Orders, edit this order, and submit it again for approval.',
    '/next/orders/'||slug||'?tab=under-supervision&q=ORD-'||n,now(),true,true,NEW.id::text)
 ON CONFLICT(id) DO NOTHING;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS erp_order_revision_notice_v1 ON erp_approvals_private.requests;
CREATE TRIGGER erp_order_revision_notice_v1 AFTER UPDATE OF status ON erp_approvals_private.requests
 FOR EACH ROW EXECUTE FUNCTION erp_approvals_private.revision_notice_v1();

-- If the optional Approvals Center notification phase is installed, avoid
-- a second generic email for this same returned cycle. Other channels and
-- approval modules retain their existing notification preferences.
CREATE OR REPLACE FUNCTION erp_approvals_private.revision_dedupe_approval_email_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.kind='outcome' AND NEW.channel='email' AND EXISTS(
   SELECT 1 FROM public.erp_order_supervision_notification_events e
   WHERE e.revision_request_id=NEW.request_id::text AND e.recipient_id=NEW.recipient_id
 ) THEN RETURN NULL; END IF;
 RETURN NEW;
END $$;
DO $$ BEGIN
 IF to_regclass('erp_approvals_private.notification_outbox') IS NOT NULL THEN
   EXECUTE 'DROP TRIGGER IF EXISTS erp_revision_dedupe_approval_email_v1 ON erp_approvals_private.notification_outbox';
   EXECUTE 'CREATE TRIGGER erp_revision_dedupe_approval_email_v1 BEFORE INSERT ON erp_approvals_private.notification_outbox FOR EACH ROW EXECUTE FUNCTION erp_approvals_private.revision_dedupe_approval_email_v1()';
 END IF;
END $$;

-- Do not send stale or cross-owner emails. The link itself grants no access.
CREATE OR REPLACE FUNCTION public.erp_order_revision_notice_current_v1(p_id text,p_lease_token text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public.erp_order_supervision_notification_events e
  JOIN erp_approvals_private.requests r ON r.id::text=e.revision_request_id
  JOIN public.team_members m ON m.id::text=e.recipient_id
  WHERE e.id=p_id AND e.status='processing' AND e.lease_token=p_lease_token AND e.lease_until>now()
    AND r.status='returned' AND r.superseded_at IS NULL AND r.owner_member_id=e.recipient_id AND e.owner_id=e.recipient_id
    AND r.subject_key='order:'||e.order_number AND coalesce(to_jsonb(m)->>'is_active','true')<>'false'
    AND EXISTS(SELECT 1 FROM public.orders o WHERE o.order_number::text=e.order_number AND o.team_member_id::text=e.recipient_id
      AND NOT erp_approvals_private.review_archived_v1(o.status::text)))
$$;

REVOKE ALL ON FUNCTION erp_approvals_private.revision_owner_view_v1(text),erp_approvals_private.revision_edit_guard_v1(),
 erp_approvals_private.revision_notice_v1(),erp_approvals_private.revision_dedupe_approval_email_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_order_revision_access_v1(text,text[]),
 public.erp_order_revision_submit_v1(text,text,text[],text,text,jsonb,text[]),
 public.erp_order_revision_notice_current_v1(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_revision_access_v1(text,text[]),
 public.erp_order_revision_submit_v1(text,text,text[],text,text,jsonb,text[]),
 public.erp_order_revision_notice_current_v1(text,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
