-- Show the exact Accounts-approved price, not supplier spend.
BEGIN;
CREATE TABLE IF NOT EXISTS erp_order_handoff_private.procurement_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 referral_id bigint NOT NULL REFERENCES erp_order_handoff_private.procurement_referrals(id),
 action text NOT NULL CHECK(action IN ('procurement_purchased','procurement_received')),
 actor text,
 at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS erp_procurement_history_referral_idx
 ON erp_order_handoff_private.procurement_history(referral_id,id);
REVOKE ALL ON erp_order_handoff_private.procurement_history FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_actor(p_id text)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT left(nullif(btrim(name::text),''),160) FROM public.team_members WHERE id::text=p_id
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.log_procurement_history()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE ref bigint; previous jsonb;
BEGIN
 IF TG_TABLE_NAME='procurement_referrals' THEN ref:=NEW.id; ELSE ref:=NEW.referral_id; END IF;
 IF TG_OP='UPDATE' THEN previous:=to_jsonb(OLD); END IF;
 -- Quantity changes distinguish batches even within one transaction.
 IF NEW.purchased_at IS NOT NULL AND (to_jsonb(NEW)->'purchased' IS DISTINCT FROM previous->'purchased'
   OR NEW.purchased_at IS DISTINCT FROM (previous->>'purchased_at')::timestamptz) THEN
  INSERT INTO erp_order_handoff_private.procurement_history(referral_id,action,actor,at)
  VALUES(ref,'procurement_purchased',erp_order_handoff_private.procurement_actor(NEW.purchased_by),NEW.purchased_at);
 END IF;
 IF NEW.received_at IS NOT NULL AND (to_jsonb(NEW)->'received' IS DISTINCT FROM previous->'received'
   OR NEW.received_at IS DISTINCT FROM (previous->>'received_at')::timestamptz) THEN
  INSERT INTO erp_order_handoff_private.procurement_history(referral_id,action,actor,at)
  VALUES(ref,'procurement_received',erp_order_handoff_private.procurement_actor(NEW.received_by),NEW.received_at);
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION erp_order_handoff_private.procurement_actor(text),
 erp_order_handoff_private.log_procurement_history() FROM PUBLIC,anon,authenticated,service_role;

-- Seed only the latest recorded actions for legacy referrals. Earlier
-- batches that were never stored aren't inferred.
LOCK TABLE erp_order_handoff_private.procurement_referrals,erp_order_handoff_private.procurement_components
 IN SHARE ROW EXCLUSIVE MODE;
WITH actions AS (
 SELECT id referral_id,purchased_at,received_at,purchased_by,received_by
 FROM erp_order_handoff_private.procurement_referrals
 UNION ALL
 SELECT referral_id,purchased_at,received_at,purchased_by,received_by FROM erp_order_handoff_private.procurement_components
), events AS (
 SELECT DISTINCT a.referral_id,v.action,v.member,v.at
 FROM actions a CROSS JOIN LATERAL (VALUES
 ('procurement_purchased',a.purchased_at,a.purchased_by),('procurement_received',a.received_at,a.received_by)
 ) v(action,at,member) WHERE v.at IS NOT NULL
)
INSERT INTO erp_order_handoff_private.procurement_history(referral_id,action,actor,at)
SELECT a.referral_id,a.action,erp_order_handoff_private.procurement_actor(a.member),a.at
FROM events a WHERE NOT EXISTS (SELECT 1 FROM erp_order_handoff_private.procurement_history h
 WHERE h.referral_id=a.referral_id AND h.action=a.action AND h.at=a.at)
ORDER BY a.referral_id,a.at,a.action;

DROP TRIGGER IF EXISTS erp_procurement_component_history ON erp_order_handoff_private.procurement_components;
CREATE TRIGGER erp_procurement_component_history AFTER INSERT OR UPDATE OF purchased,received,purchased_at,received_at
 ON erp_order_handoff_private.procurement_components FOR EACH ROW
 EXECUTE FUNCTION erp_order_handoff_private.log_procurement_history();
DROP TRIGGER IF EXISTS erp_procurement_legacy_history ON erp_order_handoff_private.procurement_referrals;
CREATE TRIGGER erp_procurement_legacy_history AFTER UPDATE OF purchased_at,received_at
 ON erp_order_handoff_private.procurement_referrals FOR EACH ROW
 EXECUTE FUNCTION erp_order_handoff_private.log_procurement_history();

CREATE OR REPLACE FUNCTION public.erp_procurement_history_v1(p_member text,p_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_order_handoff_private.procurement_referrals;
BEGIN
 IF erp_order_handoff_private.procurement_access(p_member) IS NOT TRUE
 THEN RAISE EXCEPTION 'Procurement Orders access required.' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM erp_order_handoff_private.procurement_referrals WHERE id=p_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('events',jsonb_build_array(jsonb_build_object('id','referral','action','procurement_referred',
   'actor',erp_order_handoff_private.procurement_actor(r.sent_by),'at',r.sent_at)) ||
   coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id::text,'action',e.action,'actor',e.actor,'at',e.at)
      ORDER BY e.at,e.id) FROM erp_order_handoff_private.procurement_history e WHERE e.referral_id=r.id),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.erp_procurement_prices_v1(p_member text,p_id bigint,p_tab text,p_revision text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_order_handoff_private.procurement_referrals; p jsonb; doc jsonb;
BEGIN
 IF erp_order_handoff_private.procurement_access(p_member) IS NOT TRUE
 THEN RAISE EXCEPTION 'Procurement Orders access required.' USING ERRCODE='42501'; END IF;
 IF p_tab IS NULL OR p_tab NOT IN ('not_started','purchased','delivered') THEN RETURN NULL; END IF;
 SELECT * INTO r FROM erp_order_handoff_private.procurement_referrals WHERE id=p_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 p:=erp_order_handoff_private.procurement_component_panel(r,p_tab);
 IF p IS NULL OR p->>'revision' IS DISTINCT FROM p_revision THEN RETURN NULL; END IF;
 SELECT e.document INTO doc FROM erp_order_handoff_private.events e
 WHERE e.order_number=r.order_number AND e.at=r.accounts_at AND e.event_type='accounts_approved'
 ORDER BY e.id DESC LIMIT 1;
 -- Legacy handoffs can lack an approval event; never use another approval.
 IF doc IS NULL THEN
  SELECT h.document INTO doc FROM erp_order_handoff_private.handoffs h
  WHERE h.order_number=r.order_number AND h.accounts_at=r.accounts_at;
 END IF;
 RETURN jsonb_build_object('prices',coalesce((
  SELECT jsonb_object_agg(k,price) FROM (
   SELECT md5(jsonb_build_array(coalesce(j->>'product_id',''),
       coalesce(btrim(j->>'customize_id'),''),coalesce(nullif(btrim(j->>'product_name'),''),'Component'),
       coalesce(j->>'product_url',''))::text) k,
     min((j->>'unit_price')::numeric) price
   FROM jsonb_array_elements(doc) j
   WHERE j->>'archived'='false' AND j->>'applicable'='true'
    AND erp_order_handoff_private.normal(j->>'sv_approval')='approved'
    AND erp_order_handoff_private.normal(j->>'operations_approval')<>'rejected'
    AND coalesce(btrim(j->>'rejected_reason'),'')=''
   GROUP BY 1
   -- When differently priced rows were merged, don't invent a unit price.
   HAVING count(*)=count(j->>'unit_price') AND count(DISTINCT (j->>'unit_price')::numeric)=1
     AND min((j->>'unit_price')::numeric)>=0 AND min((j->>'unit_price')::numeric)<=1e12
  ) prices WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(p->'items') i WHERE i->>'id'=prices.k)
 ),'{}'::jsonb));
END $$;

REVOKE ALL ON FUNCTION public.erp_procurement_prices_v1(text,bigint,text,text),
 public.erp_procurement_history_v1(text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_procurement_prices_v1(text,bigint,text,text),
 public.erp_procurement_history_v1(text,bigint) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
