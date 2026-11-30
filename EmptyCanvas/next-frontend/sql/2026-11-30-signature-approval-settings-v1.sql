-- ERP Signature & Approval Settings V1. Install after Approval Engine V1.
-- Configuration only. No existing approval record or order is activated/changed.
BEGIN;
DO $$
BEGIN
  IF to_regclass('erp_approvals_private.requests') IS NULL
    OR to_regclass('erp_signatures_private.versions') IS NULL
    OR to_regclass('public.erp_member_feature_profiles') IS NULL
    OR to_regclass('public.erp_member_feature_grants') IS NULL THEN
    RAISE EXCEPTION 'Install Signature Foundation, Approval Engine and Advanced Permissions first.';
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS erp_approvals_private.settings_actions (
  action_key text PRIMARY KEY,
  title text NOT NULL,
  module_label text NOT NULL,
  display_order integer NOT NULL UNIQUE
);
INSERT INTO erp_approvals_private.settings_actions(action_key,title,module_label,display_order) VALUES
  ('orders.review.request_products','Request Products','Orders Review',10),
  ('orders.review.withdraw_products','Withdraw Products','Orders Review',20),
  ('orders.review.request_maintenance','Request Maintenance','Orders Review',30),
  ('orders.operations.approve','Order approval','Operations Orders',40),
  ('orders.maintenance.close','Maintenance completion','Maintenance Orders',50),
  ('expenses.settlement','Account settlement','Expenses',60),
  ('tasks.delivery','Task / project delivery','Tasks',70),
  ('preparing.stage_close','Stage closing','Projects Preparing',80),
  ('events.confirmation','Event confirmation','Events',90)
ON CONFLICT (action_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp_approvals_private.settings_revisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  action_key text NOT NULL REFERENCES erp_approvals_private.settings_actions(action_key) ON DELETE RESTRICT,
  required boolean NOT NULL,
  mode text NOT NULL CHECK (mode IN ('single','sequential','parallel')),
  approvers jsonb NOT NULL CHECK (jsonb_typeof(approvers)='array' AND jsonb_array_length(approvers)<=30),
  updated_by_member_id text NOT NULL CHECK (updated_by_member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  updated_by_name text NOT NULL CHECK (length(btrim(updated_by_name)) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT required OR jsonb_array_length(approvers)>0)
);
CREATE INDEX IF NOT EXISTS erp_approval_settings_current_v1 ON erp_approvals_private.settings_revisions(action_key,id DESC);
ALTER TABLE erp_approvals_private.settings_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_approvals_private.settings_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE erp_approvals_private.settings_actions, erp_approvals_private.settings_revisions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE erp_approvals_private.settings_revisions_id_seq FROM PUBLIC, anon, authenticated, service_role;

-- Row lock serializes with existing grant replacement. Neither legacy access,
-- account role strings, nor a missing action grant authorize administration.
CREATE OR REPLACE FUNCTION erp_approvals_private.settings_manager_v1(p_actor text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_enabled boolean;
BEGIN
  IF NOT coalesce(p_actor ~ '^[A-Za-z0-9_-]{1,128}$',false) THEN RETURN false; END IF;
  SELECT p.enabled INTO v_enabled FROM public.erp_member_feature_profiles p WHERE p.team_member_id=p_actor FOR SHARE;
  IF v_enabled IS DISTINCT FROM true THEN RETURN false; END IF;
  RETURN EXISTS(SELECT 1 FROM public.erp_member_feature_grants g WHERE g.team_member_id=p_actor
    AND g.permission_key='account.signature_settings_manage' AND g.is_allowed IS TRUE AND g.data_scope='all')
    AND NOT EXISTS(SELECT 1 FROM public.erp_member_feature_grants g WHERE g.team_member_id=p_actor
    AND g.permission_key='account.view' AND g.is_allowed IS FALSE);
END;
$$;

-- This lock/key is also the contract for future module adapters. Read the
-- configured policy under the same locked transaction that starts a request.
-- No integration should use a settings read to change an existing cycle.
CREATE OR REPLACE FUNCTION erp_approvals_private.settings_current_v1(p_action_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_row erp_approvals_private.settings_revisions%ROWTYPE;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM erp_approvals_private.settings_actions a WHERE a.action_key=p_action_key) THEN
    RETURN jsonb_build_object('ok',false,'code','unknown_action');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-approval-policy:'||p_action_key,0));
  SELECT * INTO v_row FROM erp_approvals_private.settings_revisions r WHERE r.action_key=p_action_key ORDER BY r.id DESC LIMIT 1;
  RETURN jsonb_build_object('ok',true,'actionKey',p_action_key,'revision',v_row.id::text,
    'requireSignature',coalesce(v_row.required,false),'mode',coalesce(v_row.mode,'single'),
    'approvers',coalesce(v_row.approvers,'[]'::jsonb),'updatedAt',v_row.created_at,'updatedBy',v_row.updated_by_name);
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_approval_settings_list_v1(p_actor_member_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_rules jsonb;
BEGIN
  IF NOT erp_approvals_private.settings_manager_v1(p_actor_member_id) THEN RETURN jsonb_build_object('ok',false,'code','forbidden'); END IF;
  SELECT jsonb_agg(jsonb_build_object('actionKey',a.action_key,'title',a.title,'module',a.module_label,
    'revision',r.id::text,'requireSignature',coalesce(r.required,false),'mode',coalesce(r.mode,'single'),
    'approvers',coalesce(r.approvers,'[]'::jsonb),'updatedAt',r.created_at,'updatedBy',r.updated_by_name,
    'history',coalesce(h.items,'[]'::jsonb)) ORDER BY a.display_order) INTO v_rules
  FROM erp_approvals_private.settings_actions a
  LEFT JOIN LATERAL (SELECT * FROM erp_approvals_private.settings_revisions r WHERE r.action_key=a.action_key ORDER BY r.id DESC LIMIT 1) r ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('revision',q.id::text,'requireSignature',q.required,'mode',q.mode,
      'approvers',q.approvers,'updatedAt',q.created_at,'updatedBy',q.updated_by_name) ORDER BY q.id DESC) items
    FROM (SELECT * FROM erp_approvals_private.settings_revisions x WHERE x.action_key=a.action_key ORDER BY x.id DESC LIMIT 10) q
  ) h ON true;
  RETURN jsonb_build_object('ok',true,'rules',coalesce(v_rules,'[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_approval_settings_save_v1(
  p_actor_member_id text,p_actor_name text,p_action_key text,p_expected_revision text,p_required boolean,p_mode text,p_approvers jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_previous jsonb; v_new erp_approvals_private.settings_revisions%ROWTYPE;
BEGIN
  IF NOT erp_approvals_private.settings_manager_v1(p_actor_member_id) THEN RETURN jsonb_build_object('ok',false,'code','forbidden'); END IF;
  IF NOT coalesce(length(btrim(p_actor_name)) BETWEEN 1 AND 160 AND p_required IS NOT NULL
    AND p_mode IN ('single','sequential','parallel') AND jsonb_typeof(p_approvers)='array'
    AND octet_length(p_approvers::text)<=18000,false) THEN RETURN jsonb_build_object('ok',false,'code','invalid_policy'); END IF;
  IF jsonb_array_length(p_approvers)>30 OR (p_required AND jsonb_array_length(p_approvers)=0) THEN
    RETURN jsonb_build_object('ok',false,'code','invalid_policy');
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_approvers) a(x)
      WHERE NOT coalesce(jsonb_typeof(x)='object' AND (x-ARRAY['memberId','label'])='{}'::jsonb
        AND jsonb_typeof(x->'memberId')='string' AND (x->>'memberId') ~ '^[A-Za-z0-9_-]{1,128}$'
        AND jsonb_typeof(x->'label')='string' AND length(btrim(x->>'label')) BETWEEN 1 AND 120,false))
    OR (SELECT count(DISTINCT x->>'memberId') FROM jsonb_array_elements(p_approvers) a(x))<>jsonb_array_length(p_approvers)
  THEN RETURN jsonb_build_object('ok',false,'code','invalid_policy'); END IF;
  v_previous:=erp_approvals_private.settings_current_v1(p_action_key);
  IF v_previous->>'code'='unknown_action' THEN RETURN v_previous; END IF;
  IF (v_previous->>'revision') IS DISTINCT FROM p_expected_revision THEN
    RETURN jsonb_build_object('ok',false,'code','revision_changed');
  END IF;
  IF (v_previous->>'requireSignature')::boolean=p_required AND v_previous->>'mode'=p_mode AND v_previous->'approvers'=p_approvers THEN
    RETURN jsonb_build_object('ok',true,'changed',false,'rule',v_previous);
  END IF;
  INSERT INTO erp_approvals_private.settings_revisions(action_key,required,mode,approvers,updated_by_member_id,updated_by_name)
  VALUES(p_action_key,p_required,p_mode,p_approvers,p_actor_member_id,btrim(p_actor_name)) RETURNING * INTO v_new;
  RETURN jsonb_build_object('ok',true,'changed',true,'rule',jsonb_build_object('actionKey',p_action_key,
    'revision',v_new.id::text,'requireSignature',v_new.required,'mode',v_new.mode,'approvers',v_new.approvers,
    'updatedAt',v_new.created_at,'updatedBy',v_new.updated_by_name));
END;
$$;

REVOKE ALL ON FUNCTION erp_approvals_private.settings_manager_v1(text), erp_approvals_private.settings_current_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.erp_approval_settings_list_v1(text), public.erp_approval_settings_save_v1(text,text,text,text,boolean,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_approval_settings_list_v1(text), public.erp_approval_settings_save_v1(text,text,text,text,boolean,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
