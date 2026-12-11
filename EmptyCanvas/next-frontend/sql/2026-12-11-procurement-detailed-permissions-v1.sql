-- Add independently activated Procurement grants. No user grants or order rows
-- are inserted, changed, or backfilled. Legacy members retain Page Access.
BEGIN;
CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_feature_allowed(p_member text,p_action text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH settings AS (
  SELECT g.permission_key, g.is_allowed AND g.data_scope='all' AS allowed
  FROM public.erp_member_feature_profiles p
  JOIN public.erp_member_feature_grants g USING(team_member_id)
  WHERE p.enabled IS TRUE AND p.team_member_id=p_member
    AND g.permission_key IN ('orders.procurement.view','orders.procurement.view_details','orders.procurement.'||p_action)
 )
 SELECT CASE
  WHEN p_action IS NULL OR p_action NOT IN ('view','view_details','mark_purchased','export','history','view_creator') THEN false
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE permission_key='orders.procurement.view') THEN true
  ELSE EXISTS (SELECT 1 FROM settings WHERE permission_key='orders.procurement.view' AND allowed)
   AND EXISTS (SELECT 1 FROM settings WHERE permission_key='orders.procurement.'||p_action AND allowed)
   AND (p_action='view' OR EXISTS (SELECT 1 FROM settings WHERE permission_key='orders.procurement.view_details' AND allowed))
 END
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_access(p_member text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS (
  SELECT 1 FROM public.app_pages p JOIN public.team_member_page_access a ON a.page_id::text=p.id::text
  JOIN public.team_members m ON m.id::text=a.team_member_id::text
  WHERE p.page_key='procurement-orders' AND p.route_path='/next/procurement-orders'
   AND p.is_active AND p.is_assignable AND a.is_enabled AND m.is_active IS NOT FALSE
   AND lower(btrim(a.access_level::text)) IN ('view','edit','admin') AND m.id::text=p_member)
 AND erp_order_handoff_private.procurement_feature_allowed(p_member,'view')
$$;

CREATE OR REPLACE FUNCTION erp_order_handoff_private.procurement_can_buy(p_member text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT erp_order_handoff_private.procurement_access(p_member)
 AND erp_order_handoff_private.procurement_feature_allowed(p_member,'mark_purchased')
 AND EXISTS (
  SELECT 1 FROM public.app_pages p JOIN public.team_member_page_access a ON a.page_id::text=p.id::text
  WHERE p.page_key='procurement-orders' AND p.route_path='/next/procurement-orders'
   AND p.is_active AND p.is_assignable AND a.is_enabled AND a.team_member_id::text=p_member
   AND lower(btrim(a.access_level::text)) IN ('edit','admin')
 )
$$;

CREATE OR REPLACE FUNCTION public.erp_procurement_history_v1(p_member text,p_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_order_handoff_private.procurement_referrals;
BEGIN
 IF erp_order_handoff_private.procurement_access(p_member) IS NOT TRUE
    OR erp_order_handoff_private.procurement_feature_allowed(p_member,'history') IS NOT TRUE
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
    OR erp_order_handoff_private.procurement_feature_allowed(p_member,'view_details') IS NOT TRUE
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
  IF p_mode='procurement' AND erp_order_handoff_private.procurement_feature_allowed(p_member,'view_creator') IS NOT TRUE
   THEN RAISE EXCEPTION 'Procurement creator access required.' USING ERRCODE='42501'; END IF;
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

REVOKE ALL ON FUNCTION erp_order_handoff_private.procurement_feature_allowed(text,text),
 erp_order_handoff_private.procurement_access(text), erp_order_handoff_private.procurement_can_buy(text)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_procurement_history_v1(text,bigint),
 public.erp_procurement_prices_v1(text,bigint,text,text), public.erp_order_handoff_creator_v1(text,text,text,bigint,text)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_procurement_history_v1(text,bigint),
 public.erp_procurement_prices_v1(text,bigint,text,text), public.erp_order_handoff_creator_v1(text,text,text,bigint,text)
 TO service_role;
-- Preserve full Advanced profiles when saving the expanded feature catalog.
CREATE OR REPLACE FUNCTION public.erp_replace_member_feature_grants(
  p_member_id text,
  p_grants jsonb DEFAULT '[]'::jsonb,
  p_enabled boolean DEFAULT true
) RETURNS TABLE(version bigint, enabled boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  item jsonb;
  v_key text;
  v_scope text;
  v_rows integer;
BEGIN
  IF p_member_id IS NULL OR btrim(p_member_id) = '' OR length(p_member_id) > 128 THEN
    RAISE EXCEPTION 'Invalid member ID' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_grants) <> 'array' OR jsonb_array_length(p_grants) > 512 THEN
    RAISE EXCEPTION 'Invalid grants list' USING ERRCODE = '22023';
  END IF;

  -- Serializes simultaneous saves to the same member and increments the version
  -- atomically. A failed insert rolls back the old grants and profile update.
  INSERT INTO public.erp_member_feature_profiles(team_member_id, enabled, version)
  VALUES (p_member_id, coalesce(p_enabled, false), 1)
  ON CONFLICT (team_member_id) DO UPDATE SET
    enabled = excluded.enabled,
    version = public.erp_member_feature_profiles.version + 1,
    updated_at = now();

  DELETE FROM public.erp_member_feature_grants WHERE team_member_id = p_member_id;
  FOR item IN SELECT value FROM jsonb_array_elements(p_grants) LOOP
    v_key := item->>'key';
    v_scope := coalesce(nullif(item->>'scope', ''), 'all');
    IF v_key IS NULL OR v_key !~ '^[a-z][a-z0-9_.]{2,99}$'
       OR v_scope NOT IN ('own','assigned','team','all')
       OR jsonb_typeof(item->'allowed') <> 'boolean' THEN
      RAISE EXCEPTION 'Invalid feature grant' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.erp_member_feature_grants (team_member_id, permission_key, is_allowed, data_scope)
    VALUES (p_member_id, v_key, (item->>'allowed')::boolean, v_scope);
  END LOOP;

  RETURN QUERY SELECT p.version, p.enabled FROM public.erp_member_feature_profiles p
    WHERE p.team_member_id = p_member_id;
END;
$$;

REVOKE ALL ON FUNCTION public.erp_replace_member_feature_grants(text,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_replace_member_feature_grants(text,jsonb,boolean) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
