-- Phase 12: separate, opt-in electronic approval of a saved event plan.
-- No event workflow/status mutation, messaging, or automatic submission.
BEGIN;
DO $$ BEGIN
 IF to_regclass('public.events') IS NULL OR to_regclass('public.team_members') IS NULL
 OR to_regprocedure('public.erp_expense_settlement_approval_access_v1(text,text)') IS NULL THEN
  RAISE EXCEPTION 'Install Events and Signature Approval phases 1–11 first.';
 END IF;
END $$;
LOCK TABLE public.app_pages IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
SELECT 'event-confirmation-approvals','Event Confirmation Approvals','/next/events-calendar/approval','Approvals',997,true,true,false
WHERE NOT EXISTS(SELECT 1 FROM public.app_pages WHERE page_key='event-confirmation-approvals');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.app_pages WHERE page_key='event-confirmation-approvals'
 AND route_path='/next/events-calendar/approval' AND is_active IS TRUE AND is_assignable IS TRUE AND visible_in_sidebar IS FALSE)<>1 THEN
  RAISE EXCEPTION 'Conflicting Event Confirmation Approvals page configuration.';
 END IF;
END $$;
INSERT INTO erp_approvals_private.settings_actions(action_key,title,module_label,display_order)
VALUES('events.confirmation','Event confirmation','Events',90)
ON CONFLICT(action_key) DO NOTHING;

-- Require an actual Event Requests page grant, never a calendar/team-only grant or
-- broad admin fallback. This pilot is explicitly all-scope and does not widen scoped grants.
CREATE OR REPLACE FUNCTION erp_approvals_private.event_confirmation_access_v1(p_actor text,p_operation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE features text[]:=ARRAY['events.requests.view','events.requests.pdf']; write_access boolean;
BEGIN
 IF NOT coalesce(p_actor ~ '^[A-Za-z0-9_-]{1,128}$' AND p_operation IN ('read','submit','decide'),false) THEN RETURN false; END IF;
 write_access:=p_operation<>'read';
 IF p_operation='submit' THEN features:=array_append(features,'events.requests.edit');
 ELSIF p_operation='decide' THEN features:=array_append(features,'events.requests.workflow'); END IF;
 RETURN erp_approvals_private.review_grants_v1(p_actor,features)
 AND EXISTS (SELECT 1 FROM public.team_member_page_access g JOIN public.app_pages p ON p.id::text=g.page_id::text
  WHERE g.team_member_id::text=p_actor AND g.is_enabled IS TRUE AND p.is_active IS TRUE
  AND (regexp_replace(lower(coalesce(p.page_key,'')),'[^a-z0-9]','','g') IN ('eventrequests','eventsrequests','eventsnew','eventsrequestsnew','eventsrequestscreate')
    OR regexp_replace(lower(coalesce(p.page_name,'')),'[^a-z0-9]','','g') IN ('eventrequests','eventsrequests','eventsnew','eventsrequestsnew','eventsrequestscreate'))
  AND lower(btrim(g.access_level::text)) IN ('view','edit','admin')
  AND (NOT write_access OR lower(btrim(g.access_level::text)) IN ('edit','admin')))
 AND EXISTS (SELECT 1 FROM public.team_member_page_access g JOIN public.app_pages p ON p.id::text=g.page_id::text
  WHERE g.team_member_id::text=p_actor AND g.is_enabled IS TRUE AND p.is_active IS TRUE AND p.is_assignable IS TRUE
   AND p.page_key='event-confirmation-approvals' AND p.route_path='/next/events-calendar/approval'
   AND lower(btrim(g.access_level::text)) IN ('view','edit','admin')
   AND (NOT write_access OR lower(btrim(g.access_level::text)) IN ('edit','admin')));
END $$;
CREATE OR REPLACE FUNCTION public.erp_event_confirmation_approval_access_v1(p_actor text,p_operation text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT erp_approvals_private.event_confirmation_access_v1(p_actor,p_operation)
$$;

-- Canonicalize the saved scalar rows to strings to preserve decimal values.
-- Do not enrich the plan with the mutable catalogue or fetch any external assets.
CREATE OR REPLACE FUNCTION erp_approvals_private.event_confirmation_rows_v1(p_rows jsonb,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE item jsonb; output jsonb:='[]'::jsonb; row_values jsonb;
BEGIN
 IF p_rows IS NULL OR p_rows='null'::jsonb THEN RETURN output; END IF;
 IF jsonb_typeof(p_rows)<>'array' THEN RETURN NULL; END IF;
 IF jsonb_array_length(p_rows)>p_limit THEN RETURN NULL; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  IF jsonb_typeof(item)<>'object' THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_each(item) WHERE jsonb_typeof(value) NOT IN ('string','number','boolean','null')) THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb) INTO row_values FROM jsonb_each_text(item);
  output:=output||jsonb_build_array(row_values);
 END LOOP;
 RETURN output;
END $$;

-- Only the known fields of the saved event plan enter the revision. Confirmation,
-- execution progress and timestamps are separate operational state. Archive/cancel
-- makes the source inaccessible; completed events become read-only.
CREATE OR REPLACE FUNCTION erp_approvals_private.event_confirmation_source_v1(p_event text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE raw jsonb; owner_id text; fields jsonb; projects jsonb; marketing jsonb; venue jsonb; key text;
BEGIN
 SELECT to_jsonb(e) INTO raw FROM public.events e WHERE e.id::text=p_event;
 IF raw IS NULL OR coalesce(raw->>'status','') NOT IN ('submitted','in_progress','completed')
 OR coalesce(raw->>'is_archived','false')<>'false' THEN RETURN NULL; END IF;
 owner_id:=raw->>'created_by_user_id';
 IF NOT coalesce(owner_id ~ '^[A-Za-z0-9_-]{1,128}$',false)
 OR NOT EXISTS(SELECT 1 FROM public.team_members m WHERE m.id::text=owner_id) THEN RETURN NULL; END IF;
 fields:='{}'::jsonb;
 FOREACH key IN ARRAY ARRAY['event_code','event_name','event_type','event_type_custom','organization_name','contact_person','contact_phone','contact_email',
  'event_start_date','event_end_date','expected_attendees','audience','venue_name','venue_type','governorate','location_url','venue_setup_time',
  'requires_power','requires_internet','requires_sound_system','venue_notes','transport_rate','transport_calculation','working_cost','transport_cost',
  'total_cost','operations_notes','requester_name','created_at'] LOOP
  IF raw ? key AND jsonb_typeof(raw->key) NOT IN ('string','number','boolean','null') THEN RETURN NULL; END IF;
  fields:=fields||jsonb_build_object(key,raw->>key);
 END LOOP;
 projects:=erp_approvals_private.event_confirmation_rows_v1(raw->'projects',50);
 marketing:=erp_approvals_private.event_confirmation_rows_v1(raw->'marketing_materials',100);
 venue:=erp_approvals_private.event_confirmation_rows_v1(raw->'venue_requirements',100);
 IF projects IS NULL OR marketing IS NULL OR venue IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('eventStatus',raw->>'status','material',jsonb_build_object('reportKind','saved-event-plan-v1',
  'eventId',p_event,'sourceOwner',owner_id,'fields',fields,'projects',projects,'marketingMaterials',marketing,'venueRequirements',venue));
END $$;

-- Only the exact recorded requester can browse their own saved event plans.
CREATE OR REPLACE FUNCTION public.erp_event_confirmation_approval_list_v1(p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE output jsonb;
BEGIN
 IF NOT erp_approvals_private.event_confirmation_access_v1(p_actor,'read') THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('eventId',q.doc->>'eventId','name',q.doc#>>'{fields,event_name}',
  'code',q.doc#>>'{fields,event_code}','start',q.doc#>>'{fields,event_start_date}','total',q.doc#>>'{fields,total_cost}',
  'status',q.source->>'eventStatus') ORDER BY q.doc#>>'{fields,created_at}' DESC,q.doc->>'eventId' DESC),'[]'::jsonb)
 INTO output FROM (
  SELECT x.source,x.source->'material' AS doc FROM (
   SELECT erp_approvals_private.event_confirmation_source_v1(e.id::text) AS source
   FROM public.events e WHERE e.created_by_user_id::text=p_actor AND e.status::text IN ('submitted','in_progress','completed')
    AND coalesce(e.is_archived,false)=false ORDER BY e.created_at DESC NULLS LAST,e.id::text DESC LIMIT 100
  ) x
 ) q WHERE q.doc IS NOT NULL;
 RETURN jsonb_build_object('ok',true,'items',output);
END $$;

CREATE OR REPLACE FUNCTION public.erp_event_confirmation_approval_v1(
 p_event text,p_actor text,p_actor_name text,p_operation text,
 p_request text DEFAULT NULL,p_revision text DEFAULT NULL,p_signature text DEFAULT NULL,
 p_decision text DEFAULT NULL,p_reason text DEFAULT NULL,p_confirmed boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a constant text:='events.confirmation';
 r erp_approvals_private.requests%ROWTYPE; doc jsonb; policy jsonb; result jsonb; details jsonb;
 subject text; source jsonb; event_status text; owner_id text; revision text; signature_id text; can_submit boolean; can_act boolean;
 cert jsonb; signer_count int; n int; approvers jsonb;
BEGIN
 IF NOT coalesce(p_event ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' AND p_operation IN ('read','submit','decide','certificate','center'),false)
 OR NOT erp_approvals_private.valid_actor_v1(p_actor,p_actor_name) THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 -- Authorize before reading event details.
 IF NOT erp_approvals_private.event_confirmation_access_v1(p_actor,CASE WHEN p_operation IN ('submit','decide') THEN p_operation ELSE 'read' END) THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 subject:='event-confirmation:'||p_event;
 -- Serialize electronic decisions and lock the source row, never mutate it.
 IF p_operation IN ('submit','decide') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-event-confirmation:'||subject,0));
  PERFORM 1 FROM public.events WHERE id::text=p_event FOR SHARE;
 END IF;
 source:=erp_approvals_private.event_confirmation_source_v1(p_event);
 doc:=source->'material'; event_status:=source->>'eventStatus';
 owner_id:=doc->>'sourceOwner';
 IF doc IS NULL THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 IF p_operation='center' THEN
  -- Metadata check for a specific historical cycle; never exposes a form or ink.
  IF p_request !~ '^[1-9][0-9]{0,18}$' OR p_request IS NULL THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
  IF NOT EXISTS(SELECT 1 FROM erp_approvals_private.requests q WHERE q.id::text=p_request AND q.action_key=a AND q.subject_key=subject AND q.owner_member_id=owner_id
    AND (q.owner_member_id=p_actor OR EXISTS(SELECT 1 FROM erp_approvals_private.assignments z WHERE z.request_id=q.id AND z.member_id=p_actor))) THEN
   RETURN erp_approvals_private.error_v1('not_found');
  END IF;
  SELECT * INTO r FROM erp_approvals_private.requests q WHERE q.id::text=p_request AND q.action_key=a AND q.subject_key=subject;
  RETURN jsonb_build_object('ok',true,'actionable',event_status<>'completed' AND erp_approvals_private.event_confirmation_access_v1(p_actor,'decide'),'stale',r.superseded_at IS NULL AND r.status IN ('pending','approved')
   AND r.document_revision<>erp_approvals_private.revision_v1(r.owner_member_id,doc));
 END IF;
 SELECT * INTO r FROM erp_approvals_private.requests q WHERE q.action_key=a AND q.subject_key=subject AND q.superseded_at IS NULL;
 IF (r.id IS NULL AND p_actor<>owner_id) OR (r.id IS NOT NULL AND (r.owner_member_id<>owner_id OR (p_actor<>owner_id AND NOT EXISTS(SELECT 1 FROM erp_approvals_private.assignments z WHERE z.request_id=r.id AND z.member_id=p_actor)))) THEN
  RETURN erp_approvals_private.error_v1('not_found');
 END IF;
 IF NOT erp_approvals_private.valid_document_v1(owner_id,doc) THEN RETURN erp_approvals_private.error_v1('invalid_document'); END IF;
 revision:=erp_approvals_private.revision_v1(owner_id,doc);
 -- Only a new request reads the current rule. In-flight cycles keep the exact
 -- original reviewer list even if administrators later turn the rule off.
 IF r.id IS NULL THEN
  policy:=erp_approvals_private.settings_current_v1(a);
 ELSE policy:=r.workflow_snapshot; END IF;
 can_submit:=event_status IN ('submitted','in_progress') AND erp_approvals_private.event_confirmation_access_v1(p_actor,'submit') AND owner_id=p_actor AND
   (CASE WHEN r.id IS NULL THEN coalesce((policy->>'requireSignature')::boolean,false)
      ELSE r.status='returned' OR (r.status IN ('pending','approved') AND r.document_revision<>revision) END);
 can_act:=event_status IN ('submitted','in_progress') AND erp_approvals_private.event_confirmation_access_v1(p_actor,'decide') AND r.id IS NOT NULL AND r.status='pending'
   AND r.document_revision=revision AND erp_approvals_private.can_decide_v1(r.id,p_actor);
 SELECT id::text INTO signature_id FROM erp_signatures_private.versions WHERE member_id=p_actor ORDER BY id DESC LIMIT 1;
 IF p_operation='submit' THEN
  IF NOT can_submit OR p_confirmed IS NOT TRUE OR p_revision IS DISTINCT FROM revision OR p_request IS DISTINCT FROM r.id::text THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  approvers:=policy->'approvers';
  -- A configured but inaccessible approver would strand any new cycle.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(approvers) z WHERE NOT erp_approvals_private.event_confirmation_access_v1(z->>'memberId','decide')) THEN
   RETURN erp_approvals_private.error_v1('approver_access_required');
  END IF;
  IF r.id IS NULL THEN
   policy:=jsonb_build_object('mode',policy->>'mode','approvers',approvers,'policyRevision',policy->>'revision');
  END IF;
  RETURN public.erp_approval_start_v1(a,subject,owner_id,p_actor,p_actor_name,doc,policy,r.id::text,
   CASE WHEN r.id IS NULL OR r.status='returned' THEN 'submit' ELSE 'reconcile' END);
 ELSIF p_operation='decide' THEN
  IF NOT can_act OR p_request IS DISTINCT FROM r.id::text OR p_revision IS DISTINCT FROM revision THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  RETURN public.erp_approval_decide_v1(p_request,a,subject,p_actor,p_actor_name,p_decision,p_reason,p_confirmed,p_revision,p_signature,owner_id,doc);
 ELSIF p_operation='certificate' THEN
  IF r.id IS NULL OR r.status<>'approved' OR r.document_revision<>revision OR p_revision IS DISTINCT FROM revision THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  SELECT count(*) INTO n FROM erp_approvals_private.assignments z WHERE z.request_id=r.id;
  SELECT count(*),jsonb_agg(jsonb_build_object('name',d.actor_name,'decidedAt',d.decided_at,'version',d.signature_version_id::text,
    'ordinal',z.ordinal,'png',v.png_base64,'digest',d.signature_sha256) ORDER BY z.ordinal)
   INTO signer_count,cert FROM erp_approvals_private.decisions d
   JOIN erp_approvals_private.assignments z ON z.request_id=d.request_id AND z.member_id=d.actor_member_id
   JOIN erp_signatures_private.versions v ON v.id=d.signature_version_id AND v.member_id=d.actor_member_id AND v.sha256=d.signature_sha256
   WHERE d.request_id=r.id AND d.decision='approve' AND d.document_revision=r.document_revision;
  IF signer_count<>(CASE WHEN r.workflow_mode='single' THEN 1 ELSE n END) OR signer_count<1 THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  RETURN jsonb_build_object('ok',true,'document',doc,'certificate',jsonb_build_object('orderNumber',p_event,'actionKey',a,
    'cycle',r.cycle_number,'mode',r.workflow_mode,'closedAt',r.closed_at,'revision',revision,'signatures',cert));
 END IF;
 IF r.id IS NOT NULL THEN
  result:=public.erp_approval_get_v1(r.id::text,a,subject,p_actor,false,false,owner_id,doc);
  IF result->>'ok'<>'true' THEN RETURN result; END IF;
  details:=result->'request';
 END IF;
 RETURN jsonb_build_object('ok',true,'document',doc,'currentRevision',revision,
  'ruleEnabled',CASE WHEN r.id IS NULL THEN coalesce((policy->>'requireSignature')::boolean,false) ELSE true END,
  'eventStatus',event_status,'request',details,'canSubmit',can_submit,'canAct',can_act,'signatureVersion',CASE WHEN can_act THEN signature_id ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION erp_approvals_private.event_confirmation_access_v1(text,text),erp_approvals_private.event_confirmation_rows_v1(jsonb,integer),erp_approvals_private.event_confirmation_source_v1(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_event_confirmation_approval_access_v1(text,text),public.erp_event_confirmation_approval_list_v1(text),public.erp_event_confirmation_approval_v1(text,text,text,text,text,text,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_event_confirmation_approval_access_v1(text,text),public.erp_event_confirmation_approval_list_v1(text),public.erp_event_confirmation_approval_v1(text,text,text,text,text,text,text,text,text,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
