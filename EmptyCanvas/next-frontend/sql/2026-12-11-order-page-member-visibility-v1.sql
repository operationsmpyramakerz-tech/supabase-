BEGIN;
CREATE TABLE IF NOT EXISTS public.erp_order_page_member_visibility (
  member_id text NOT NULL,
  page_key text NOT NULL CHECK(page_key IN ('orders.my','orders.review','orders.accounts','orders.warehouse','orders.operations','orders.maintenance','orders.procurement')),
  enabled boolean NOT NULL,
  owner_ids text[] NOT NULL CHECK(cardinality(owner_ids)<=500),
  revision bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id,page_key)
);
ALTER TABLE public.erp_order_page_member_visibility ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_order_page_member_visibility FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.erp_order_page_member_visibility TO service_role;

CREATE OR REPLACE FUNCTION public.erp_order_page_members_save_v1(
  p_member text,p_page text,p_on boolean,p_ids text[],p_revision bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result public.erp_order_page_member_visibility;
BEGIN
 IF p_member IS NULL OR p_member !~ '^[A-Za-z0-9_-]{1,128}$' OR p_page IS NULL OR p_page NOT IN
 ('orders.my','orders.review','orders.accounts','orders.warehouse','orders.operations','orders.maintenance','orders.procurement')
 OR p_on IS NULL OR p_ids IS NULL OR cardinality(p_ids)>500 OR
 EXISTS(SELECT 1 FROM unnest(p_ids) AS id WHERE id IS NULL OR id !~ '^[A-Za-z0-9_-]{1,128}$') OR
 (SELECT count(DISTINCT id) FROM unnest(p_ids) id)<>cardinality(p_ids)
 THEN RAISE EXCEPTION 'Invalid visibility selection.' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('erp-order-page:'||p_member||':'||p_page,0));
 IF NOT EXISTS(SELECT 1 FROM public.team_members m WHERE m.id::text=p_member)
 OR EXISTS(SELECT 1 FROM unnest(p_ids) AS pick(id) WHERE NOT EXISTS(SELECT 1 FROM public.team_members m WHERE m.id::text=pick.id))
 THEN RAISE EXCEPTION 'A selected user is no longer available.' USING ERRCODE='23503'; END IF;
 SELECT * INTO result FROM public.erp_order_page_member_visibility WHERE member_id=p_member AND page_key=p_page;
 IF result.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Visibility was changed. Reopen this page and retry.' USING ERRCODE='40001'; END IF;
 IF NOT p_on THEN p_ids:='{}'; END IF;
 INSERT INTO public.erp_order_page_member_visibility AS scopes(member_id,page_key,enabled,owner_ids)
 VALUES(p_member,p_page,p_on,p_ids)
 ON CONFLICT(member_id,page_key) DO UPDATE SET enabled=excluded.enabled,owner_ids=excluded.owner_ids,
 revision=scopes.revision+1,updated_at=now()
 RETURNING * INTO result;
 IF p_page='orders.review' THEN
  -- Existing Review signing, history, and notification checks use this
  -- junction. Keep the selection and the legacy grant in one transaction.
  DELETE FROM public.team_member_sv_schools WHERE team_member_id::text=p_member;
  INSERT INTO public.team_member_sv_schools(team_member_id,visible_team_member_id,visible_team_member_name)
  SELECT r.team_member_id,r.visible_team_member_id,r.visible_team_member_name
  FROM public.team_members m CROSS JOIN LATERAL jsonb_populate_record(NULL::public.team_member_sv_schools,
    jsonb_build_object('team_member_id',p_member,'visible_team_member_id',m.id::text,'visible_team_member_name',
      coalesce(nullif(to_jsonb(m)->>'name',''),nullif(to_jsonb(m)->>'Name','')))) r
  WHERE m.id::text=ANY(p_ids);
 END IF;
 RETURN jsonb_build_object('enabled',result.enabled,'memberIds',to_jsonb(result.owner_ids),'revision',result.revision::text);
END;
$$;

-- Batch validate entire orders by stored owner IDs, including direct links
-- addressed by procurement referral rather than by order number.
CREATE OR REPLACE FUNCTION public.erp_order_page_visible_records_v1(p_member text,p_page text,p_numbers text[],p_referrals text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE allowed text[];
BEGIN
 IF p_member IS NULL OR p_page IS NULL OR p_page NOT IN ('orders.accounts','orders.warehouse','orders.procurement','orders.maintenance')
 OR p_numbers IS NULL OR p_referrals IS NULL OR cardinality(p_numbers)>500 OR cardinality(p_referrals)>500
 OR EXISTS(SELECT 1 FROM unnest(p_numbers) n WHERE n IS NULL OR n !~ '^[1-9][0-9]{0,9}$')
 OR EXISTS(SELECT 1 FROM unnest(p_referrals) id WHERE id IS NULL OR id !~ '^[1-9][0-9]{0,17}$') THEN
  RAISE EXCEPTION 'Invalid order visibility request.' USING ERRCODE='22023';
 END IF;
 SELECT owner_ids INTO allowed FROM public.erp_order_page_member_visibility
  WHERE member_id=p_member AND page_key=p_page AND enabled;
 IF NOT FOUND THEN RETURN jsonb_build_object('restricted',false); END IF;
 RETURN (
 WITH refs AS (
  SELECT r.id::text id,r.order_number::text n FROM erp_order_handoff_private.procurement_referrals r
  WHERE r.id=ANY(p_referrals::bigint[])
 ), wanted AS (
  SELECT unnest(p_numbers) n UNION SELECT n FROM refs
 ), visible AS (
  SELECT w.n FROM wanted w JOIN public.orders o ON o.order_number::text=w.n
  GROUP BY w.n HAVING bool_and(coalesce(o.team_member_id::text=ANY(allowed),false))
 )
 SELECT jsonb_build_object('restricted',true,'numbers',coalesce((SELECT jsonb_agg(n ORDER BY n) FROM visible),'[]'::jsonb),
  'referrals',coalesce((SELECT jsonb_agg(refs.id ORDER BY refs.id) FROM refs JOIN visible USING(n)),'[]'::jsonb))
 );
END;
$$;
REVOKE ALL ON FUNCTION public.erp_order_page_members_save_v1(text,text,boolean,text[],bigint),
 public.erp_order_page_visible_records_v1(text,text,text[],text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_page_members_save_v1(text,text,boolean,text[],bigint),
 public.erp_order_page_visible_records_v1(text,text,text[],text[]) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
