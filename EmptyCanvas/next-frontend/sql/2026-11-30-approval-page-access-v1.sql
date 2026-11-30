-- Phase 7: private, per-member rollout of the two new approval workspaces.
-- No member grants are created, changed or deleted. No workflow/rule changes.
BEGIN;
DO $$
BEGIN
 IF to_regclass('public.app_pages') IS NULL OR to_regclass('public.team_member_page_access') IS NULL
 OR to_regclass('public.team_members') IS NULL THEN
  RAISE EXCEPTION 'Install the ERP Users Center Page Access schema first.';
 END IF;
END $$;
LOCK TABLE public.app_pages IN SHARE ROW EXCLUSIVE MODE;

-- Match the existing Users Center app_pages catalog format. Show in Page
-- Access but not the primary dock/sidebar. Only a later per-member Save
-- Access can enable the page. Re-running this migration preserves grants.
INSERT INTO public.app_pages
 (page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
SELECT v.page_key,v.page_name,v.route_path,'Approvals',v.sort_order,true,true,false
FROM (VALUES
 ('approvals-center','Approvals Center','/next/approvals',991),
 ('approval-settings','Signature & Approval Settings','/next/approval-settings',992)
) AS v(page_key,page_name,route_path,sort_order)
WHERE NOT EXISTS (SELECT 1 FROM public.app_pages p WHERE p.page_key=v.page_key);

-- If another migration configured different metadata, fail safely instead
-- of silently opening a different route or rewriting existing page access.
DO $$
BEGIN
 IF (SELECT count(*) FROM public.app_pages p WHERE p.page_key='approvals-center'
   AND p.route_path='/next/approvals' AND p.is_active IS TRUE
   AND p.is_assignable IS TRUE AND p.visible_in_sidebar IS FALSE) <> 1
 OR (SELECT count(*) FROM public.app_pages p WHERE p.page_key='approval-settings'
   AND p.route_path='/next/approval-settings' AND p.is_active IS TRUE
   AND p.is_assignable IS TRUE AND p.visible_in_sidebar IS FALSE) <> 1 THEN
  RAISE EXCEPTION 'Conflicting approval page configuration; no changes applied.';
 END IF;
END $$;

-- Service-only live check for the explicit enabled page row. The signed-in
-- session supplies p_member_id, never client data. Do not use an admin role,
-- inherited name/alias or an unrelated Profile grant as proof of access.
CREATE OR REPLACE FUNCTION public.erp_approval_page_access_v1(p_member_id text,p_page_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(p_member_id ~ '^[A-Za-z0-9_-]{1,128}$',false) AND EXISTS (
  SELECT 1 FROM public.app_pages p
  JOIN public.team_member_page_access a ON a.page_id::text=p.id::text
  JOIN public.team_members m ON m.id::text=a.team_member_id::text
  WHERE p.page_key=p_page_key
    AND ((p_page_key='approvals-center' AND p.route_path='/next/approvals')
      OR (p_page_key='approval-settings' AND p.route_path='/next/approval-settings'))
    AND p.is_active IS TRUE AND p.is_assignable IS TRUE
    AND a.team_member_id::text=p_member_id AND a.is_enabled IS TRUE
    AND lower(btrim(a.access_level::text)) IN ('view','edit','admin')
    AND coalesce(to_jsonb(m)->>'is_active','true')<>'false'
 )
$$;
REVOKE ALL ON FUNCTION public.erp_approval_page_access_v1(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_approval_page_access_v1(text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
