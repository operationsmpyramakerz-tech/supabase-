-- Return the saved creator ID only for an authorized, exact order/referral.
BEGIN;
CREATE OR REPLACE FUNCTION public.erp_order_handoff_creator_v1(
 p_member text,p_mode text,p_number text,p_referral bigint,p_tab text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE visible jsonb; doc jsonb; r erp_order_handoff_private.procurement_referrals; owner_id text;
BEGIN
 IF p_mode IN ('accounts','warehouse') AND p_referral IS NULL THEN
  visible:=public.erp_order_handoff_exact_v1(p_member,p_mode,p_number);
  IF visible->'orders'->0->>'orderNumber' IS DISTINCT FROM p_number OR p_number IS NULL THEN RETURN NULL; END IF;
  RETURN erp_order_handoff_private.source(p_number)->>'ownerId';
 ELSIF p_mode IN ('procurement','receiving') AND p_number IS NULL AND p_referral IS NOT NULL
   AND p_tab IN ('not_started','purchased','delivered') THEN
  visible:=public.erp_procurement_orders_v3(p_member,CASE WHEN p_mode='receiving' THEN 'warehouse' ELSE 'procurement' END,
    p_tab,NULL,NULL,p_referral);
  IF visible->'orders'->0->>'referralId' IS DISTINCT FROM p_referral::text THEN RETURN NULL; END IF;
  SELECT * INTO r FROM erp_order_handoff_private.procurement_referrals WHERE id=p_referral;
  SELECT e.document INTO doc FROM erp_order_handoff_private.events e
   WHERE e.order_number=r.order_number AND e.at=r.accounts_at AND e.event_type='accounts_approved' ORDER BY e.id DESC LIMIT 1;
  IF doc IS NULL THEN
   SELECT h.document INTO doc FROM erp_order_handoff_private.handoffs h
    WHERE h.order_number=r.order_number AND h.accounts_at=r.accounts_at;
  END IF;
  -- Multiple owners or missing IDs must not resolve to a similarly named person.
  SELECT min(bound.id) INTO owner_id FROM jsonb_array_elements(doc) j
   CROSS JOIN LATERAL (SELECT coalesce(nullif(btrim(j->>'team_member_id'),''),nullif(btrim(j->>'legacy_owner_id'),'')) id) bound
   WHERE j->>'archived'='false' AND j->>'applicable'='true'
   HAVING count(DISTINCT bound.id)=1 AND count(bound.id)=count(*);
  RETURN owner_id;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.erp_order_handoff_creator_v1(text,text,text,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_handoff_creator_v1(text,text,text,bigint,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
