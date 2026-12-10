-- Display name only: Procurement cards use the same visual layout as Accounts.
-- Requires 2026-12-10-procurement-order-status-v1.sql. No data or status changes.
BEGIN;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_payload(p_ref erp_order_handoff_private.procurement_referrals)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE snapshot jsonb; st text; requester text;
BEGIN
 IF p_ref.received_at IS NOT NULL THEN st:='delivered';
 ELSIF p_ref.purchased_at IS NOT NULL THEN st:='purchased';
 ELSE st:='not_started'; END IF;
 IF st='not_started' THEN
   snapshot:=erp_order_handoff_private.procurement_live(p_ref.order_number,p_ref.accounts_at,p_ref.quantities);
 ELSE
   snapshot:=p_ref.purchased_snapshot;
 END IF;
 IF snapshot IS NULL THEN RETURN NULL; END IF;
 requester:=nullif(btrim(snapshot->>'requesterName'),'');
 IF requester IS NULL THEN
  -- Only a same-approval handoff may identify the requester for a referral.
  -- Never resolve a historical referral by order number alone.
  SELECT left(nullif(btrim(m.name::text),''),160) INTO requester
  FROM (
    SELECT min(owner_id) owner_id
    FROM erp_order_handoff_private.handoffs h
    CROSS JOIN LATERAL jsonb_array_elements(h.document) entry
    CROSS JOIN LATERAL (SELECT coalesce(nullif(btrim(entry->>'team_member_id'),''),nullif(btrim(entry->>'legacy_owner_id'),'')) owner_id) ids
    WHERE h.order_number=p_ref.order_number AND h.accounts_at=p_ref.accounts_at
      AND entry->>'archived'='false' AND entry->>'applicable'='true'
    HAVING count(DISTINCT owner_id)=1 AND count(owner_id)=count(*)
  ) bound
  JOIN public.team_members m ON m.id::text=bound.owner_id;
 END IF;
 RETURN snapshot || jsonb_build_object('requesterName',requester,'referralId',p_ref.id::text,'state',st,'sentAt',p_ref.sent_at,
  'purchasedAt',p_ref.purchased_at,'receivedAt',p_ref.received_at,
  'revision',md5(jsonb_build_array(p_ref.id,st,snapshot-'requesterName')::text));
END $$;

REVOKE ALL ON FUNCTION erp_order_handoff_private.procurement_payload(erp_order_handoff_private.procurement_referrals)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
