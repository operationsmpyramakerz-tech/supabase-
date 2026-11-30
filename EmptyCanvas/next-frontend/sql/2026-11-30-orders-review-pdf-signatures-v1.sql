-- Phase 6: read-only, service-role-only certificate for authenticated full order PDFs.
-- Install AFTER Phase 5. No changes to historic records or approval workflows.
BEGIN;
DO $$
BEGIN
 IF to_regprocedure('erp_approvals_private.review_source_v1(text)') IS NULL
 OR to_regclass('erp_approvals_private.decisions') IS NULL
 OR to_regclass('erp_signatures_private.versions') IS NULL THEN
  RAISE EXCEPTION 'Install Orders Review Sign & Approve V1 first.';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.erp_order_review_pdf_certificate_v1(
 p_number text, p_owner text, p_action text, p_rows jsonb, p_scope text, p_actor text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 s jsonb; r erp_approvals_private.requests%ROWTYPE;
 material jsonb; signatures jsonb; expected integer; actual integer;
BEGIN
 IF NOT coalesce(p_number ~ '^[1-9][0-9]{0,9}$' AND p_owner ~ '^[A-Za-z0-9_-]{1,128}$'
  AND p_action IN ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
  AND jsonb_typeof(p_rows)='array' AND octet_length(p_rows::text)<=524288,false) THEN RETURN NULL; END IF;
 IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500 THEN RETURN NULL; END IF;
 IF NOT coalesce(p_scope IN ('current','review','maintenance','operations'),false) THEN RETURN NULL; END IF;
 -- Reviewers must have the exact same persisted supervisor relation required
 -- by Sign & Approve; never infer access to saved ink from a display name.
 IF p_scope='review' AND NOT coalesce(p_actor ~ '^[A-Za-z0-9_-]{1,128}$'
   AND EXISTS (SELECT 1 FROM public.team_member_sv_schools j
     WHERE j.team_member_id::text=p_actor AND j.visible_team_member_id::text=p_owner),false) THEN RETURN NULL; END IF;
 -- Read the current source, request and immutable decision/signature versions
 -- in one STABLE statement snapshot. Never substitute current account ink.
 r:=erp_approvals_private.review_current_v1(p_number);
 IF r.id IS NULL OR r.status<>'approved' OR r.superseded_at IS NOT NULL OR r.closed_at IS NULL
  OR r.owner_member_id<>p_owner OR r.action_key<>p_action THEN RETURN NULL; END IF;
 s:=erp_approvals_private.review_source_v1(p_number);
 IF (s->>'valid')::boolean IS NOT TRUE OR (s->>'approved')::boolean IS NOT TRUE
  OR (s->>'active')::int<>jsonb_array_length(p_rows)
  OR s->>'owner' IS DISTINCT FROM p_owner OR s->>'action' IS DISTINCT FROM p_action
  OR r.document_snapshot IS DISTINCT FROM s->'document'
  OR r.document_revision IS DISTINCT FROM erp_approvals_private.revision_v1(p_owner,s->'document')
 THEN RETURN NULL; END IF;
 SELECT jsonb_agg(erp_approvals_private.review_material_v1(x) ORDER BY x->>'id') INTO material
 FROM jsonb_array_elements(p_rows) x;
 -- The exact material of the rows used for this export must match both the
 -- live source and the signed document, not a separately fetched report.
 IF r.document_snapshot->'items' IS DISTINCT FROM material THEN RETURN NULL; END IF;
 SELECT CASE WHEN r.workflow_mode='single' THEN 1 ELSE count(*)::int END INTO expected
 FROM erp_approvals_private.assignments WHERE request_id=r.id;
 SELECT count(*)::int INTO actual FROM erp_approvals_private.decisions WHERE request_id=r.id;
 IF expected NOT BETWEEN 1 AND 30 OR actual<>expected THEN RETURN NULL; END IF;
 SELECT jsonb_agg(jsonb_build_object(
   'name',d.actor_name,'decidedAt',d.decided_at,'version',v.id::text,
   'digest',d.signature_sha256,'png',v.png_base64,'ordinal',a.ordinal
  ) ORDER BY a.ordinal) INTO signatures
 FROM erp_approvals_private.decisions d
 JOIN erp_approvals_private.assignments a ON a.request_id=d.request_id AND a.member_id=d.actor_member_id
 JOIN erp_signatures_private.versions v ON v.id=d.signature_version_id AND v.member_id=d.actor_member_id
 WHERE d.request_id=r.id AND d.decision='approve' AND d.document_revision=r.document_revision
  AND d.decided_at<=r.closed_at AND v.sha256=d.signature_sha256
  AND encode(sha256(decode(v.png_base64,'base64')),'hex')=d.signature_sha256;
 IF signatures IS NULL OR jsonb_array_length(signatures)<>expected THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('orderNumber',p_number,'actionKey',p_action,'cycle',r.cycle_number,
  'mode',r.workflow_mode,'closedAt',r.closed_at,'revision',r.document_revision,'signatures',signatures);
END $$;
REVOKE ALL ON FUNCTION public.erp_order_review_pdf_certificate_v1(text,text,text,jsonb,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_order_review_pdf_certificate_v1(text,text,text,jsonb,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
