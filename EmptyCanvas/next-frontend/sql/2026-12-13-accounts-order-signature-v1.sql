-- Accounts approval signs the existing handoff decision; no order or stock
-- history is rewritten. Old approvals intentionally have no signature.
BEGIN;
DO $$
BEGIN
 IF to_regclass('erp_signatures_private.versions') IS NULL
   OR to_regclass('erp_order_handoff_private.events') IS NULL
   OR to_regprocedure('public.erp_order_page_visible_records_v1(text,text,text[],text[])') IS NULL THEN
   RAISE EXCEPTION 'Install Signature Foundation, Warehouse/Accounts handoff and Order Page Visibility first.';
 END IF;
END $$;

ALTER TABLE erp_order_handoff_private.events
  ADD COLUMN IF NOT EXISTS accounts_signature_version_id bigint
    REFERENCES erp_signatures_private.versions(id);
CREATE INDEX IF NOT EXISTS accounts_signed_events_lookup_idx
  ON erp_order_handoff_private.events(order_number, at)
  WHERE event_type='accounts_approved' AND accounts_signature_version_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.erp_accounts_order_sign_v1(
  p_member text, p_number text, p_revision text, p_signature text, p_confirmed boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s jsonb; h erp_order_handoff_private.handoffs; v erp_signatures_private.versions;
  actor text; seen jsonb; decision_at timestamptz;
BEGIN
  IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$', false)
     OR NOT coalesce(p_revision ~ '^[a-f0-9]{32}$', false)
     OR NOT coalesce(p_signature ~ '^[1-9][0-9]{0,18}$', false) OR p_confirmed IS NOT TRUE THEN
    RAISE EXCEPTION 'Open the current order and confirm with your saved signature.' USING ERRCODE='22023';
  END IF;
  IF erp_order_handoff_private.page_access(p_member,'accounts',true) IS NOT TRUE THEN
    RAISE EXCEPTION 'Accounts edit access required.' USING ERRCODE='42501';
  END IF;
  -- Use the same lock order as review and the previous handoff decision.
  LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-review-order:'||p_number,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-order-page:'||p_member||':orders.accounts',0));
  seen := public.erp_order_page_visible_records_v1(p_member,'orders.accounts',ARRAY[p_number],ARRAY[]::text[]);
  IF erp_order_handoff_private.page_access(p_member,'accounts',true) IS NOT TRUE
     OR ((seen->>'restricted')::boolean IS TRUE AND NOT coalesce(seen->'numbers' ? p_number,false)) THEN
    RAISE EXCEPTION 'Accounts access required for this order.' USING ERRCODE='42501';
  END IF;
  s := erp_order_handoff_private.source(p_number);
  SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
  IF md5((s->'document')::text) IS DISTINCT FROM p_revision THEN
    RETURN jsonb_build_object('ok',false,'error','Order changed. Refresh and review it again.');
  END IF;
  IF erp_order_handoff_private.state(s,h) IS DISTINCT FROM 'pending_accounts' THEN
    RETURN jsonb_build_object('ok',false,'error','This order is no longer waiting for Accounts approval. Refresh the list.');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-signature-version:'||p_member,0));
  SELECT * INTO v FROM erp_signatures_private.versions WHERE member_id=p_member ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','Register your signature in Account before approving.'); END IF;
  IF v.id::text IS DISTINCT FROM p_signature THEN
    RETURN jsonb_build_object('ok',false,'error','Your signature changed. Cancel and reopen Sign & Approve.');
  END IF;
  SELECT left(coalesce(nullif(btrim(m.name::text),''),'Team member'),160) INTO actor
    FROM public.team_members m WHERE m.id::text=p_member;
  decision_at := clock_timestamp();
  INSERT INTO erp_order_handoff_private.handoffs(order_number,document,accounts_by,accounts_name,accounts_at)
    VALUES(p_number,s->'document',p_member,actor,decision_at)
    ON CONFLICT(order_number) DO UPDATE SET document=excluded.document,accounts_by=excluded.accounts_by,
      accounts_name=excluded.accounts_name,accounts_at=excluded.accounts_at,
      warehouse_by=NULL,warehouse_name=NULL,warehouse_at=NULL,collected_at=NULL;
  INSERT INTO erp_order_handoff_private.events(order_number,event_type,actor_id,actor_name,document,at,accounts_signature_version_id)
    VALUES(p_number,'accounts_approved',p_member,actor,s->'document',decision_at,v.id);
  RETURN jsonb_build_object('ok',true);
END $$;

-- Fail closed for a stale browser or deployment using the unsigned endpoint.
CREATE OR REPLACE FUNCTION public.erp_order_handoff_decide_v1(p_member text,p_mode text,p_number text,p_revision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF erp_order_handoff_private.page_access(p_member,p_mode,true) IS NOT TRUE THEN
    RAISE EXCEPTION 'Edit access required.' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('ok',false,'error',CASE WHEN p_mode='warehouse'
    THEN 'Select component quantities to prepare in the updated Warehouse Orders page.'
    ELSE 'Accounts approval now requires a signature. Refresh and choose Sign & Approve.' END);
END $$;

-- Return only the signed event attached to the exact, still-current handoff.
-- Never read the user's latest profile signature for an approved order.
CREATE OR REPLACE FUNCTION public.erp_accounts_order_signature_read_v1(
  p_member text, p_scope text, p_number text
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE seen jsonb; s jsonb;
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('accounts','warehouse') OR NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$',false) THEN
    RAISE EXCEPTION 'Invalid order or workspace.' USING ERRCODE='22023';
  END IF;
  IF erp_order_handoff_private.page_access(p_member,p_scope,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Page access required.' USING ERRCODE='42501';
  END IF;
  seen := public.erp_order_page_visible_records_v1(p_member,'orders.'||p_scope,ARRAY[p_number],ARRAY[]::text[]);
  IF (seen->>'restricted')::boolean IS TRUE AND NOT coalesce(seen->'numbers' ? p_number,false) THEN
    RAISE EXCEPTION 'Order visibility access required.' USING ERRCODE='42501';
  END IF;
  s := erp_order_handoff_private.source(p_number);
  IF (s->>'valid')::boolean IS NOT TRUE OR (s->>'approved')::boolean IS NOT TRUE OR
     erp_order_handoff_private.normal(s->>'type') NOT IN ('requestproducts','withdrawproducts') THEN RETURN NULL; END IF;
  RETURN (
    SELECT jsonb_build_object('orderNumber', p_number, 'name', e.actor_name,
       'decidedAt', e.at, 'png', v.png_base64, 'digest', v.sha256, 'version', v.id::text)
    FROM erp_order_handoff_private.handoffs h
    JOIN erp_order_handoff_private.events e ON e.order_number=h.order_number AND e.at=h.accounts_at
      AND e.event_type='accounts_approved' AND e.actor_id=h.accounts_by AND e.document=h.document
    JOIN erp_signatures_private.versions v ON v.id=e.accounts_signature_version_id AND v.member_id=e.actor_id
    WHERE h.order_number=p_number AND h.document=s->'document'
    ORDER BY e.id DESC LIMIT 1
  );
END $$;

REVOKE ALL ON FUNCTION public.erp_accounts_order_sign_v1(text,text,text,text,boolean),
  public.erp_accounts_order_signature_read_v1(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_accounts_order_sign_v1(text,text,text,text,boolean),
  public.erp_accounts_order_signature_read_v1(text,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
