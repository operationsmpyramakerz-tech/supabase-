-- ERP Approval Engine V1
-- Prerequisite: 2026-11-30-signature-foundation-v1.sql.
-- No existing order/business tables or status values are changed.
-- Only module-authorized Next server adapters may use these service-role RPCs.
BEGIN;

DO $$
BEGIN
  IF to_regclass('erp_signatures_private.versions') IS NULL THEN
    RAISE EXCEPTION 'Install ERP Signature Foundation V1 first.';
  END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS erp_approvals_private;
REVOKE ALL ON SCHEMA erp_approvals_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS erp_approvals_private.requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  action_key text NOT NULL CHECK (action_key ~ '^[a-z][a-z0-9_.-]{2,95}$'),
  subject_key text NOT NULL CHECK (subject_key ~ '^[A-Za-z0-9:_.-]{1,160}$'),
  cycle_number integer NOT NULL CHECK (cycle_number >= 1),
  previous_request_id bigint REFERENCES erp_approvals_private.requests(id) ON DELETE RESTRICT,
  owner_member_id text NOT NULL CHECK (owner_member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  document_snapshot jsonb NOT NULL CHECK (jsonb_typeof(document_snapshot) = 'object' AND octet_length(document_snapshot::text) <= 262144),
  document_revision text NOT NULL CHECK (document_revision ~ '^[a-f0-9]{64}$'),
  workflow_mode text NOT NULL CHECK (workflow_mode IN ('single', 'sequential', 'parallel')),
  workflow_snapshot jsonb NOT NULL CHECK (jsonb_typeof(workflow_snapshot) = 'object'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'returned', 'rejected')),
  created_by_member_id text NOT NULL CHECK (created_by_member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  superseded_at timestamptz,
  UNIQUE (action_key, subject_key, cycle_number),
  CHECK ((status = 'pending') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS erp_approval_one_current_v1
ON erp_approvals_private.requests(action_key, subject_key) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS erp_approval_owner_v1 ON erp_approvals_private.requests(owner_member_id, id DESC);

CREATE TABLE IF NOT EXISTS erp_approvals_private.assignments (
  request_id bigint NOT NULL REFERENCES erp_approvals_private.requests(id) ON DELETE RESTRICT,
  member_id text NOT NULL CHECK (member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 30),
  label text NOT NULL CHECK (length(label) <= 120),
  PRIMARY KEY (request_id, member_id),
  UNIQUE (request_id, ordinal)
);
CREATE INDEX IF NOT EXISTS erp_approval_assignee_v1 ON erp_approvals_private.assignments(member_id, request_id DESC);

CREATE TABLE IF NOT EXISTS erp_approvals_private.decisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL,
  actor_member_id text NOT NULL,
  actor_name text NOT NULL CHECK (length(btrim(actor_name)) BETWEEN 1 AND 160),
  decision text NOT NULL CHECK (decision IN ('approve','return','reject')),
  reason text,
  document_revision text NOT NULL CHECK (document_revision ~ '^[a-f0-9]{64}$'),
  signature_version_id bigint REFERENCES erp_signatures_private.versions(id) ON DELETE RESTRICT,
  signature_sha256 text,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (request_id, actor_member_id) REFERENCES erp_approvals_private.assignments(request_id, member_id) ON DELETE RESTRICT,
  UNIQUE (request_id, actor_member_id),
  CHECK (
    (decision = 'approve' AND reason IS NULL AND signature_version_id IS NOT NULL AND signature_sha256 ~ '^[a-f0-9]{64}$' AND signature_sha256 IS NOT NULL)
    OR
    (decision IN ('return','reject') AND reason IS NOT NULL AND length(btrim(reason)) BETWEEN 1 AND 2000 AND signature_version_id IS NULL AND signature_sha256 IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS erp_approvals_private.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES erp_approvals_private.requests(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN ('submitted','resubmitted','superseded','signed','approved','returned','rejected')),
  actor_member_id text NOT NULL CHECK (actor_member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  actor_name text NOT NULL CHECK (length(btrim(actor_name)) BETWEEN 1 AND 160),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS erp_approval_events_request_v1 ON erp_approvals_private.events(request_id, id);

ALTER TABLE erp_approvals_private.requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_approvals_private.assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_approvals_private.decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_approvals_private.events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA erp_approvals_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA erp_approvals_private FROM PUBLIC, anon, authenticated, service_role;

-- Only a material snapshot constructed by the module's trusted server
-- adapter is hashed. Never hash a client-supplied rendered document.
CREATE OR REPLACE FUNCTION erp_approvals_private.revision_v1(p_owner text, p_document jsonb)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT encode(sha256(convert_to(jsonb_build_object('owner', p_owner, 'document', p_document)::text, 'UTF8')), 'hex')
$$;

CREATE OR REPLACE FUNCTION erp_approvals_private.error_v1(p_code text)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('ok',false,'code',p_code)
$$;

CREATE OR REPLACE FUNCTION erp_approvals_private.valid_actor_v1(p_id text, p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(p_id ~ '^[A-Za-z0-9_-]{1,128}$' AND length(btrim(p_name)) BETWEEN 1 AND 160, false)
$$;

CREATE OR REPLACE FUNCTION erp_approvals_private.valid_document_v1(p_owner text, p_document jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(p_owner ~ '^[A-Za-z0-9_-]{1,128}$' AND jsonb_typeof(p_document) = 'object' AND octet_length(p_document::text) <= 262144, false)
$$;

-- A single workflow is one of the assigned eligible approvers; parallel
-- requires all; sequential requires all in the saved ordinal order.
CREATE OR REPLACE FUNCTION erp_approvals_private.can_decide_v1(p_request_id bigint, p_member text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1
    FROM erp_approvals_private.requests r
    JOIN erp_approvals_private.assignments a ON a.request_id = r.id AND a.member_id = p_member
    WHERE r.id = p_request_id AND r.status = 'pending' AND r.superseded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM erp_approvals_private.decisions d WHERE d.request_id = r.id AND d.actor_member_id = p_member)
      AND (r.workflow_mode <> 'sequential' OR NOT EXISTS (
        SELECT 1 FROM erp_approvals_private.assignments earlier
        WHERE earlier.request_id = r.id AND earlier.ordinal < a.ordinal
        AND NOT EXISTS (SELECT 1 FROM erp_approvals_private.decisions d WHERE d.request_id = r.id AND d.actor_member_id = earlier.member_id AND d.decision = 'approve')
      ))
  )
$$;

CREATE OR REPLACE FUNCTION erp_approvals_private.summary_v1(r erp_approvals_private.requests, p_member text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'id',r.id::text,'actionKey',r.action_key,'subjectKey',r.subject_key,
    'cycle',r.cycle_number,'previousRequestId',r.previous_request_id::text,'ownerMemberId',r.owner_member_id,
    'documentRevision',r.document_revision,'mode',r.workflow_mode,'status',r.status,
    'isCurrent',r.superseded_at IS NULL,'supersededAt',r.superseded_at,
    'createdAt',r.created_at,'closedAt',r.closed_at,
    'approvedCount',(SELECT count(*) FROM erp_approvals_private.decisions d WHERE d.request_id=r.id AND d.decision='approve'),
    'requiredCount',CASE WHEN r.workflow_mode='single' THEN 1 ELSE (SELECT count(*) FROM erp_approvals_private.assignments a WHERE a.request_id=r.id) END,
    -- Queue hint only: the module must still authorize access and verify the revision.
    'awaitingMember',erp_approvals_private.can_decide_v1(r.id,p_member)
  )
$$;

-- Initial submission: operation=submit, expected request ID=NULL.
-- Return for revision: only the owner resubmits, with the prior request ID.
-- Reconciliation: internal module adapter calls this after a material edit.
-- It never creates a request for a previously untracked legacy document.
-- Existing rejected cycles are terminal; no silent reopening.
CREATE OR REPLACE FUNCTION public.erp_approval_start_v1(
  p_action_key text, p_subject_key text, p_owner_member_id text,
  p_actor_member_id text, p_actor_name text, p_document jsonb,
  p_workflow jsonb, p_expected_request_id text, p_operation text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_previous erp_approvals_private.requests%ROWTYPE;
  v_request erp_approvals_private.requests%ROWTYPE;
  v_approvers jsonb;
  v_mode text;
  v_revision text;
  v_cycle integer;
  v_event text;
BEGIN
  IF NOT coalesce(p_action_key ~ '^[a-z][a-z0-9_.-]{2,95}$' AND p_subject_key ~ '^[A-Za-z0-9:_.-]{1,160}$',false)
     OR NOT erp_approvals_private.valid_actor_v1(p_actor_member_id,p_actor_name)
     OR NOT erp_approvals_private.valid_document_v1(p_owner_member_id,p_document)
     OR NOT coalesce(p_operation IN ('submit','reconcile'),false) THEN
    RETURN erp_approvals_private.error_v1('invalid_request');
  END IF;
  IF p_expected_request_id IS NOT NULL AND p_expected_request_id !~ '^[1-9][0-9]{0,18}$' THEN
    RETURN erp_approvals_private.error_v1('invalid_request');
  END IF;
  v_revision := erp_approvals_private.revision_v1(p_owner_member_id,p_document);
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-approval-subject:'||p_action_key||':'||p_subject_key,0));
  SELECT * INTO v_previous FROM erp_approvals_private.requests
    WHERE action_key=p_action_key AND subject_key=p_subject_key AND superseded_at IS NULL FOR UPDATE;
  IF v_previous.id::text IS DISTINCT FROM p_expected_request_id THEN
    RETURN erp_approvals_private.error_v1('request_changed');
  END IF;
  IF v_previous.id IS NULL THEN
    IF p_operation='reconcile' THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
    v_cycle:=1;
    v_event:='submitted';
  ELSE
    IF v_previous.status='rejected' THEN
      RETURN erp_approvals_private.error_v1('rejected_terminal');
    END IF;
    IF v_previous.status='returned' THEN
      IF p_operation='reconcile' THEN
        RETURN jsonb_build_object('ok',true,'created',false,'request',erp_approvals_private.summary_v1(v_previous,p_actor_member_id));
      END IF;
      IF p_actor_member_id<>v_previous.owner_member_id OR p_owner_member_id<>v_previous.owner_member_id THEN
        RETURN erp_approvals_private.error_v1('owner_required');
      END IF;
      v_event:='resubmitted';
    ELSE
      IF v_previous.document_snapshot=p_document AND v_previous.owner_member_id=p_owner_member_id THEN
        RETURN jsonb_build_object('ok',true,'created',false,'request',erp_approvals_private.summary_v1(v_previous,p_actor_member_id));
      END IF;
      IF p_operation<>'reconcile' THEN RETURN erp_approvals_private.error_v1('revision_changed'); END IF;
      v_event:='resubmitted';
    END IF;
    v_cycle:=v_previous.cycle_number+1;
  END IF;

  -- Validate the saved policy before closing an existing cycle.
  IF NOT coalesce(jsonb_typeof(p_workflow)='object' AND octet_length(p_workflow::text)<=32000,false) THEN
    RETURN erp_approvals_private.error_v1('invalid_workflow');
  END IF;
  IF (p_workflow - ARRAY['mode','approvers','policyRevision']) <> '{}'::jsonb THEN
    RETURN erp_approvals_private.error_v1('invalid_workflow');
  END IF;
  v_mode:=p_workflow->>'mode';
  v_approvers:=p_workflow->'approvers';
  IF NOT coalesce(v_mode IN ('single','parallel','sequential') AND jsonb_typeof(v_approvers)='array',false) THEN
    RETURN erp_approvals_private.error_v1('invalid_workflow');
  END IF;
  IF jsonb_array_length(v_approvers) NOT BETWEEN 1 AND 30 THEN RETURN erp_approvals_private.error_v1('invalid_workflow'); END IF;
  IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_approvers) a(x)
      WHERE NOT coalesce(jsonb_typeof(x)='object' AND jsonb_typeof(x->'memberId')='string'
        AND (x - ARRAY['memberId','label']) = '{}'::jsonb
        AND (x->>'memberId') ~ '^[A-Za-z0-9_-]{1,128}$'
        AND (NOT (x ? 'label') OR (jsonb_typeof(x->'label')='string' AND length(x->>'label')<=120)),false)
    ) OR (SELECT count(DISTINCT x->>'memberId') FROM jsonb_array_elements(v_approvers) a(x))<>jsonb_array_length(v_approvers) THEN
    RETURN erp_approvals_private.error_v1('invalid_workflow');
  END IF;
  IF p_workflow ? 'policyRevision' AND NOT coalesce(jsonb_typeof(p_workflow->'policyRevision')='string' AND length(p_workflow->>'policyRevision')<=100,false) THEN
    RETURN erp_approvals_private.error_v1('invalid_workflow');
  END IF;

  IF v_previous.id IS NOT NULL THEN
    UPDATE erp_approvals_private.requests SET superseded_at=clock_timestamp() WHERE id=v_previous.id;
  END IF;
  INSERT INTO erp_approvals_private.requests(
    action_key,subject_key,cycle_number,previous_request_id,owner_member_id,document_snapshot,document_revision,workflow_mode,workflow_snapshot,created_by_member_id
  ) VALUES (
    p_action_key,p_subject_key,v_cycle,v_previous.id,p_owner_member_id,p_document,v_revision,v_mode,p_workflow,p_actor_member_id
  ) RETURNING * INTO v_request;
  INSERT INTO erp_approvals_private.assignments(request_id,member_id,ordinal,label)
    SELECT v_request.id,x->>'memberId',n::integer,coalesce(x->>'label','')
    FROM jsonb_array_elements(v_approvers) WITH ORDINALITY a(x,n);
  IF v_previous.id IS NOT NULL THEN
    INSERT INTO erp_approvals_private.events(request_id,event_type,actor_member_id,actor_name,data)
      VALUES(v_previous.id,'superseded',p_actor_member_id,btrim(p_actor_name),jsonb_build_object('replacementRequestId',v_request.id::text,'previousStatus',v_previous.status));
  END IF;
  INSERT INTO erp_approvals_private.events(request_id,event_type,actor_member_id,actor_name,data)
    VALUES(v_request.id,v_event,p_actor_member_id,btrim(p_actor_name),jsonb_build_object('revision',v_revision,'previousRequestId',v_previous.id::text,'operation',p_operation));
  RETURN jsonb_build_object('ok',true,'created',true,'request',erp_approvals_private.summary_v1(v_request,p_actor_member_id));
END;
$$;

-- The module adapter MUST obtain the current material fields from the source
-- under its own database transaction/row locks. In production integration the
-- final business-status update must be in that same SQL transaction. This
-- engine alone never changes the business record or makes an order Approved.
CREATE OR REPLACE FUNCTION public.erp_approval_decide_v1(
  p_request_id text, p_action_key text, p_subject_key text, p_actor_member_id text, p_actor_name text,
  p_decision text, p_reason text, p_confirmed boolean,
  p_expected_document_revision text, p_expected_signature_version text,
  p_current_owner_member_id text, p_current_document jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_request erp_approvals_private.requests%ROWTYPE;
  v_signature erp_signatures_private.versions%ROWTYPE;
  v_decision_id bigint;
  v_complete boolean:=false;
  v_status text;
  v_event text;
BEGIN
  IF NOT coalesce(p_request_id ~ '^[1-9][0-9]{0,18}$',false)
     OR NOT erp_approvals_private.valid_actor_v1(p_actor_member_id,p_actor_name)
     OR NOT coalesce(p_decision IN ('approve','return','reject'),false)
     OR NOT erp_approvals_private.valid_document_v1(p_current_owner_member_id,p_current_document)
     OR NOT coalesce(p_expected_document_revision ~ '^[a-f0-9]{64}$',false) THEN
    RETURN erp_approvals_private.error_v1('invalid_request');
  END IF;
  IF p_request_id::numeric>9223372036854775807::numeric THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
  IF p_confirmed IS DISTINCT FROM true THEN RETURN erp_approvals_private.error_v1('confirmation_required'); END IF;
  IF p_decision IN ('return','reject') AND NOT coalesce(length(btrim(p_reason)) BETWEEN 1 AND 2000,false) THEN RETURN erp_approvals_private.error_v1('reason_required'); END IF;
  SELECT * INTO v_request FROM erp_approvals_private.requests WHERE id=p_request_id::bigint;
  IF NOT FOUND OR v_request.action_key IS DISTINCT FROM p_action_key OR v_request.subject_key IS DISTINCT FROM p_subject_key
    OR NOT EXISTS(SELECT 1 FROM erp_approvals_private.assignments WHERE request_id=v_request.id AND member_id=p_actor_member_id) THEN
    RETURN erp_approvals_private.error_v1('not_found');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-approval-subject:'||v_request.action_key||':'||v_request.subject_key,0));
  SELECT * INTO v_request FROM erp_approvals_private.requests WHERE id=v_request.id FOR UPDATE;
  IF v_request.superseded_at IS NOT NULL OR v_request.status<>'pending' THEN RETURN erp_approvals_private.error_v1('request_closed'); END IF;
  IF EXISTS(SELECT 1 FROM erp_approvals_private.decisions WHERE request_id=v_request.id AND actor_member_id=p_actor_member_id) THEN RETURN erp_approvals_private.error_v1('already_decided'); END IF;
  IF NOT erp_approvals_private.can_decide_v1(v_request.id,p_actor_member_id) THEN RETURN erp_approvals_private.error_v1('waiting_for_previous'); END IF;
  IF v_request.document_revision<>p_expected_document_revision OR v_request.owner_member_id<>p_current_owner_member_id OR v_request.document_snapshot<>p_current_document THEN
    RETURN erp_approvals_private.error_v1('revision_changed');
  END IF;

  IF p_decision='approve' THEN
    -- Same lock as Signature Foundation save: a concurrent signature change
    -- cannot result in a different signature being silently applied.
    PERFORM pg_advisory_xact_lock(hashtextextended('erp-signature-version:'||p_actor_member_id,0));
    SELECT * INTO v_signature FROM erp_signatures_private.versions WHERE member_id=p_actor_member_id ORDER BY id DESC LIMIT 1;
    IF NOT FOUND THEN RETURN erp_approvals_private.error_v1('signature_required'); END IF;
    IF v_signature.id::text IS DISTINCT FROM p_expected_signature_version THEN RETURN erp_approvals_private.error_v1('signature_changed'); END IF;
  END IF;

  INSERT INTO erp_approvals_private.decisions(request_id,actor_member_id,actor_name,decision,reason,document_revision,signature_version_id,signature_sha256)
  VALUES(v_request.id,p_actor_member_id,btrim(p_actor_name),p_decision,
    CASE WHEN p_decision='approve' THEN NULL ELSE btrim(p_reason) END,
    v_request.document_revision,v_signature.id,v_signature.sha256)
  RETURNING id INTO v_decision_id;
  IF p_decision='approve' THEN
    v_complete:=v_request.workflow_mode='single' OR NOT EXISTS (
      SELECT 1 FROM erp_approvals_private.assignments a WHERE a.request_id=v_request.id
        AND NOT EXISTS (SELECT 1 FROM erp_approvals_private.decisions d WHERE d.request_id=a.request_id AND d.actor_member_id=a.member_id AND d.decision='approve')
    );
    v_status:=CASE WHEN v_complete THEN 'approved' ELSE 'pending' END;
    v_event:='signed';
  ELSE
    v_status:=CASE WHEN p_decision='return' THEN 'returned' ELSE 'rejected' END;
    v_event:=v_status;
  END IF;
  IF v_status<>'pending' THEN
    UPDATE erp_approvals_private.requests SET status=v_status,closed_at=clock_timestamp() WHERE id=v_request.id RETURNING * INTO v_request;
  END IF;
  INSERT INTO erp_approvals_private.events(request_id,event_type,actor_member_id,actor_name,data)
    VALUES(v_request.id,v_event,p_actor_member_id,btrim(p_actor_name),jsonb_build_object('decisionId',v_decision_id::text,'status',v_status));
  IF v_complete THEN
    INSERT INTO erp_approvals_private.events(request_id,event_type,actor_member_id,actor_name,data)
      VALUES(v_request.id,'approved',p_actor_member_id,btrim(p_actor_name),jsonb_build_object('revision',v_request.document_revision));
  END IF;
  RETURN jsonb_build_object('ok',true,'decisionId',v_decision_id::text,'request',erp_approvals_private.summary_v1(v_request,p_actor_member_id));
END;
$$;

-- Details are scoped to the saved owner or an assigned approver. The server
-- must also enforce the current module's view/supervision permissions.
-- Raw ink is not returned by default; only explicit authorized detail reads.
CREATE OR REPLACE FUNCTION public.erp_approval_get_v1(
  p_request_id text, p_action_key text, p_subject_key text, p_actor_member_id text, p_include_document boolean DEFAULT false,
  p_include_signatures boolean DEFAULT false, p_current_owner_member_id text DEFAULT NULL,
  p_current_document jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  r erp_approvals_private.requests%ROWTYPE;
  v_matches boolean;
  v_assignments jsonb;
  v_decisions jsonb;
  v_events jsonb;
BEGIN
  IF NOT coalesce(p_request_id ~ '^[1-9][0-9]{0,18}$' AND p_actor_member_id ~ '^[A-Za-z0-9_-]{1,128}$',false) THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
  IF p_request_id::numeric>9223372036854775807::numeric THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
  SELECT * INTO r FROM erp_approvals_private.requests WHERE id=p_request_id::bigint;
  IF NOT FOUND OR r.action_key IS DISTINCT FROM p_action_key OR r.subject_key IS DISTINCT FROM p_subject_key
    OR (r.owner_member_id<>p_actor_member_id AND NOT EXISTS(
    SELECT 1 FROM erp_approvals_private.assignments a WHERE a.request_id=r.id AND a.member_id=p_actor_member_id
  )) THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
  v_matches:=CASE WHEN erp_approvals_private.valid_document_v1(p_current_owner_member_id,p_current_document)
    THEN (r.owner_member_id=p_current_owner_member_id AND r.document_snapshot=p_current_document) ELSE NULL END;
  SELECT coalesce(jsonb_agg(jsonb_build_object('memberId',a.member_id,'label',a.label,'ordinal',a.ordinal,'stageStatus',
    CASE WHEN d.decision='approve' THEN 'signed' WHEN d.decision='return' THEN 'returned' WHEN d.decision='reject' THEN 'rejected'
      WHEN r.superseded_at IS NOT NULL OR r.status<>'pending' THEN 'closed'
      WHEN erp_approvals_private.can_decide_v1(r.id,a.member_id) THEN 'pending' ELSE 'waiting' END
    ) ORDER BY a.ordinal),'[]'::jsonb) INTO v_assignments
    FROM erp_approvals_private.assignments a LEFT JOIN erp_approvals_private.decisions d ON d.request_id=a.request_id AND d.actor_member_id=a.member_id WHERE a.request_id=r.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.id::text,'actorMemberId',d.actor_member_id,'actorName',d.actor_name,'decision',d.decision,
    'reason',d.reason,'documentRevision',d.document_revision,'signatureVersion',d.signature_version_id::text,
    'signatureDigest',d.signature_sha256,'decidedAt',d.decided_at)
    || CASE WHEN p_include_signatures IS TRUE AND d.signature_version_id IS NOT NULL THEN jsonb_build_object('signaturePng',s.png_base64) ELSE '{}'::jsonb END
    ORDER BY d.id),'[]'::jsonb) INTO v_decisions
    FROM erp_approvals_private.decisions d LEFT JOIN erp_signatures_private.versions s ON s.id=d.signature_version_id
    WHERE d.request_id=r.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id::text,'type',e.event_type,'actorMemberId',e.actor_member_id,'actorName',e.actor_name,'data',e.data,'createdAt',e.created_at) ORDER BY e.id),'[]'::jsonb)
    INTO v_events FROM erp_approvals_private.events e WHERE e.request_id=r.id;
  RETURN jsonb_build_object('ok',true,'request',erp_approvals_private.summary_v1(r,p_actor_member_id)
    ||jsonb_build_object('revisionMatches',v_matches,'effectiveStatus',
      CASE WHEN r.superseded_at IS NOT NULL THEN 'superseded' WHEN v_matches IS FALSE AND r.status IN ('pending','approved') THEN 'reapproval_required' ELSE r.status END,
      'verifiedCurrentApproval',(r.superseded_at IS NULL AND r.status='approved' AND v_matches IS TRUE),
      'assignments',v_assignments,'decisions',v_decisions,'events',v_events)
    || CASE WHEN p_include_document IS TRUE THEN jsonb_build_object('documentSnapshot',r.document_snapshot,'workflowSnapshot',r.workflow_snapshot) ELSE '{}'::jsonb END
  );
END;
$$;

-- Metadata-only queue (for a future Approvals Center). Scope is checked using
-- membership/ownership and no private image or material snapshot is included.
CREATE OR REPLACE FUNCTION public.erp_approval_list_v1(
  p_actor_member_id text, p_scope text DEFAULT 'all', p_status text DEFAULT 'all',
  p_before_id text DEFAULT NULL, p_limit integer DEFAULT 30
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_limit integer; v_before bigint; v_items jsonb; v_more boolean;
BEGIN
  IF NOT coalesce(p_actor_member_id ~ '^[A-Za-z0-9_-]{1,128}$' AND p_scope IN('all','assigned','owned')
    AND p_status IN('all','pending','approved','returned','rejected','superseded'),false) THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
  IF p_before_id IS NOT NULL THEN
    IF p_before_id !~ '^[1-9][0-9]{0,18}$' THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
    IF p_before_id::numeric>9223372036854775807::numeric THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
    v_before:=p_before_id::bigint;
  END IF;
  v_limit:=greatest(1,least(50,coalesce(p_limit,30)));
  WITH matching AS (
    SELECT r FROM erp_approvals_private.requests r
    WHERE (v_before IS NULL OR r.id<v_before)
      AND ((p_scope IN('all','owned') AND r.owner_member_id=p_actor_member_id)
        OR (p_scope IN('all','assigned') AND EXISTS(SELECT 1 FROM erp_approvals_private.assignments a WHERE a.request_id=r.id AND a.member_id=p_actor_member_id)))
      AND (p_status='all' OR (p_status='superseded' AND r.superseded_at IS NOT NULL)
        OR (r.superseded_at IS NULL AND r.status=p_status))
    ORDER BY r.id DESC LIMIT v_limit+1
  ), numbered AS (
    SELECT r,row_number() OVER(ORDER BY (r).id DESC) n FROM matching
  )
  SELECT coalesce(jsonb_agg(erp_approvals_private.summary_v1(r,p_actor_member_id) ORDER BY (r).id DESC) FILTER (WHERE n<=v_limit),'[]'::jsonb),
    coalesce(bool_or(n>v_limit),false) INTO v_items,v_more FROM numbered;
  RETURN jsonb_build_object('ok',true,'items',v_items,'hasMore',v_more,'nextCursor',CASE WHEN v_more THEN v_items->(jsonb_array_length(v_items)-1)->>'id' ELSE NULL END);
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA erp_approvals_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.erp_approval_start_v1(text,text,text,text,text,jsonb,jsonb,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erp_approval_decide_v1(text,text,text,text,text,text,text,boolean,text,text,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erp_approval_get_v1(text,text,text,text,boolean,boolean,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erp_approval_list_v1(text,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_approval_start_v1(text,text,text,text,text,jsonb,jsonb,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.erp_approval_decide_v1(text,text,text,text,text,text,text,boolean,text,text,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.erp_approval_get_v1(text,text,text,text,boolean,boolean,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.erp_approval_list_v1(text,text,text,text,integer) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
