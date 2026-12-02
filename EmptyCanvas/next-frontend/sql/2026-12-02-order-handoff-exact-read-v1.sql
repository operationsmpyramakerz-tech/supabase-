-- Apply after the 2026-12-01 Accounts/Warehouse handoff and delivered-history migrations.
-- Read-only performance optimization: do not change any existing functions,
-- order data, handoffs, permissions, approval/receipt triggers or list search.
BEGIN;

CREATE OR REPLACE FUNCTION public.erp_order_handoff_exact_v1(
  p_member text, p_mode text, p_number text
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  s jsonb;
  h erp_order_handoff_private.handoffs;
  item jsonb;
  history_items jsonb;
  st text;
  edit_allowed boolean;
BEGIN
  IF erp_order_handoff_private.page_access(p_member,p_mode,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Accounts/Warehouse page access required.' USING ERRCODE='42501';
  END IF;
  IF p_number IS NULL OR p_number !~ '^[1-9][0-9]{0,9}$' THEN
    RAISE EXCEPTION 'Invalid order number.' USING ERRCODE='22023';
  END IF;
  edit_allowed := erp_order_handoff_private.page_access(p_member,p_mode,true);

  -- Equivalent to the candidate predicate in list_v1, but it only touches
  -- the requested number before computing the expensive source/revision.
  IF EXISTS (
    SELECT 1 FROM public.orders o
    WHERE o.order_number::text=p_number
      AND erp_order_handoff_private.applies(to_jsonb(o))
      AND (erp_order_handoff_private.normal(o.sv_approval::text)='approved'
        OR erp_order_handoff_private.normal(o.status::text) ~ '(arrived|delivered|received)')
  ) THEN
    s := erp_order_handoff_private.source(p_number);
    SELECT * INTO h FROM erp_order_handoff_private.handoffs WHERE order_number=p_number;
    st := erp_order_handoff_private.state(s,h);
    item := erp_order_handoff_private.payload(s,h);
    IF st='legacy' AND (s->>'valid')::boolean THEN
      history_items := erp_order_handoff_private.delivered_history_items(p_number);
      IF history_items IS NOT NULL THEN
        st := 'collected';
        item := item || jsonb_build_object('state','collected','items',history_items,'historicalDelivery',true);
      END IF;
    END IF;
    IF st IN ('pending_accounts','preparing','ready','collected')
      AND (p_mode='accounts' OR st<>'pending_accounts') THEN
      item := erp_order_handoff_private.for_mode(item,p_mode);
      RETURN jsonb_build_object('orders',jsonb_build_array(item),'nextCursor',NULL,'canAct',edit_allowed);
    END IF;
  END IF;
  RETURN jsonb_build_object('orders','[]'::jsonb,'nextCursor',NULL,'canAct',edit_allowed);
END $$;

REVOKE ALL ON FUNCTION public.erp_order_handoff_exact_v1(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_exact_v1(text,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
