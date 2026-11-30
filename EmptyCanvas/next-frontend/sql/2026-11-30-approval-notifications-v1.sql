-- Phase 13: opt-in notification, reminder and manager escalation pilot.
-- No approval decision, source, grant, signature or operational status is written.
BEGIN;
DO $$ BEGIN
 IF to_regprocedure('public.erp_event_confirmation_approval_access_v1(text,text)') IS NULL
 OR to_regprocedure('erp_approvals_private.pr_source_v1(text)') IS NULL
 OR to_regprocedure('erp_approvals_private.maintenance_report_source_v1(text)') IS NULL
 OR to_regprocedure('erp_approvals_private.preparing_stage_approval_source_v1(text,text)') IS NULL
 OR to_regprocedure('erp_approvals_private.expense_settlement_source_v1(text)') IS NULL THEN
  RAISE EXCEPTION 'Install Signature Approval phases 1–12 first.';
 END IF;
END $$;
LOCK TABLE public.app_pages IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
SELECT 'approval-notifications','Approval Notifications','/next/approvals/notifications','Approvals',998,true,true,false
WHERE NOT EXISTS(SELECT 1 FROM public.app_pages WHERE page_key='approval-notifications');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.app_pages WHERE page_key='approval-notifications' AND route_path='/next/approvals/notifications'
  AND is_active IS TRUE AND is_assignable IS TRUE AND visible_in_sidebar IS FALSE)<>1 THEN
  RAISE EXCEPTION 'Conflicting Approval Notifications page configuration.';
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS erp_approvals_private.notification_settings (
 member_id text PRIMARY KEY CHECK(member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
 enabled boolean NOT NULL DEFAULT false,
 in_app boolean NOT NULL DEFAULT true, push boolean NOT NULL DEFAULT false, email boolean NOT NULL DEFAULT false,
 reminder_hours integer NOT NULL DEFAULT 24 CHECK(reminder_hours IN (12,24,48)),
 escalation_hours integer NOT NULL DEFAULT 48 CHECK(escalation_hours IN (24,48,72,96)),
 share_escalation boolean NOT NULL DEFAULT false, receive_escalation boolean NOT NULL DEFAULT false,
 activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(escalation_hours>reminder_hours), CHECK(NOT enabled OR in_app OR push OR email)
);
CREATE TABLE IF NOT EXISTS erp_approvals_private.notification_manager_routes (
 approver_member_id text PRIMARY KEY CHECK(approver_member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
 manager_member_id text NOT NULL CHECK(manager_member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
 configured_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(approver_member_id<>manager_member_id)
);
CREATE TABLE IF NOT EXISTS erp_approvals_private.notification_outbox (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 request_id bigint NOT NULL REFERENCES erp_approvals_private.requests(id) ON DELETE RESTRICT,
 recipient_id text NOT NULL, approver_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('initial','reminder','escalation','outcome')),
 channel text NOT NULL CHECK(channel IN ('in_app','push','email')),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','processing','sent','skipped','failed')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease_token uuid, lease_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
 UNIQUE(request_id,recipient_id,approver_id,kind,channel)
);
CREATE INDEX IF NOT EXISTS erp_approval_notif_pending_v1 ON erp_approvals_private.notification_outbox(next_attempt_at,id)
 WHERE state IN ('pending','processing');
CREATE TABLE IF NOT EXISTS erp_approvals_private.notification_scan_state (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), last_request_id bigint NOT NULL DEFAULT 0
);
INSERT INTO erp_approvals_private.notification_scan_state(id) VALUES(true) ON CONFLICT DO NOTHING;
ALTER TABLE erp_approvals_private.notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_approvals_private.notification_manager_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_approvals_private.notification_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_approvals_private.notification_scan_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON erp_approvals_private.notification_settings,erp_approvals_private.notification_manager_routes,
 erp_approvals_private.notification_outbox,erp_approvals_private.notification_scan_state FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE erp_approvals_private.notification_outbox_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION erp_approvals_private.notification_page_v1(p_member text,p_write boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT public.erp_approval_page_access_v1(p_member,'approvals-center') AND EXISTS(
  SELECT 1 FROM public.team_member_page_access a JOIN public.app_pages p ON p.id::text=a.page_id::text
  WHERE a.team_member_id::text=p_member AND a.is_enabled IS TRUE AND p.is_active IS TRUE AND p.is_assignable IS TRUE
  AND p.page_key='approval-notifications' AND p.route_path='/next/approvals/notifications'
  AND lower(btrim(a.access_level::text)) IN ('view','edit','admin')
  AND (NOT p_write OR lower(btrim(a.access_level::text)) IN ('edit','admin')))
$$;
CREATE OR REPLACE FUNCTION erp_approvals_private.notification_access_v1(p_member text,p_write boolean)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT erp_approvals_private.notification_page_v1(p_member,p_write) THEN RETURN false; END IF;
 RETURN erp_approvals_private.review_grants_v1(p_member,ARRAY['account.view','notifications.view','notifications.preferences']);
END $$;
CREATE OR REPLACE FUNCTION erp_approvals_private.notification_admin_v1(p_member text)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 RETURN erp_approvals_private.notification_access_v1(p_member,true)
   AND public.erp_approval_page_access_v1(p_member,'approval-settings')
   AND erp_approvals_private.settings_manager_v1(p_member);
END $$;
CREATE OR REPLACE FUNCTION public.erp_approval_notification_access_v1(p_member text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT erp_approvals_private.notification_access_v1(p_member,false)
$$;

-- Only an explicit current source page grant qualifies; no broad role fallback.
CREATE OR REPLACE FUNCTION erp_approvals_private.notification_business_page_v1(p_member text,p_names text[],p_edit boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public.team_member_page_access a JOIN public.app_pages p ON p.id::text=a.page_id::text
  WHERE a.team_member_id::text=p_member AND a.is_enabled IS TRUE AND p.is_active IS TRUE
  AND (regexp_replace(lower(coalesce(p.page_name,'')),'[^a-z0-9]','','g')=ANY(p_names)
   OR regexp_replace(lower(coalesce(p.page_key,'')),'[^a-z0-9]','','g')=ANY(p_names))
  AND lower(btrim(a.access_level::text)) IN ('view','edit','admin')
  AND (NOT p_edit OR lower(btrim(a.access_level::text)) IN ('edit','admin')))
$$;

-- Reuse each canonical source adapter and re-check saved material, ownership,
-- source permission and the exact current cycle. Never disclose documents to
-- the notification worker. No signer's signature bytes are read.
CREATE OR REPLACE FUNCTION erp_approvals_private.notification_source_v1(r erp_approvals_private.requests,p_member text,p_decide boolean)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE doc jsonb; s jsonb; ref text; stage text;
BEGIN
 IF r.id IS NULL OR r.superseded_at IS NOT NULL OR NOT erp_approvals_private.notification_access_v1(p_member,false) THEN RETURN false; END IF;
 IF p_decide THEN
  IF NOT erp_approvals_private.can_decide_v1(r.id,p_member) THEN RETURN false; END IF;
 ELSIF r.owner_member_id<>p_member OR r.status='pending' THEN RETURN false; END IF;
 IF r.action_key IN ('orders.review.request_products','orders.review.withdraw_products','orders.review.request_maintenance')
  AND r.subject_key ~ '^order:[1-9][0-9]{0,9}$' THEN
  ref:=split_part(r.subject_key,':',2);
  IF p_decide THEN
   IF NOT erp_approvals_private.notification_business_page_v1(p_member,ARRAY['ordersreview'],true)
    OR NOT erp_approvals_private.review_grants_v1(p_member,ARRAY['orders.review.view','orders.review.view_details','orders.review.approve','orders.review.bulk_approve'])
    OR NOT EXISTS(SELECT 1 FROM public.team_member_sv_schools j WHERE j.team_member_id::text=p_member AND j.visible_team_member_id::text=r.owner_member_id) THEN RETURN false; END IF;
  ELSE
   IF NOT erp_approvals_private.notification_business_page_v1(p_member,ARRAY['currentorders','myorders'],false)
    OR NOT erp_approvals_private.review_grants_v1(p_member,ARRAY['orders.my.view','orders.my.view_details']) THEN RETURN false; END IF;
  END IF;
  s:=erp_approvals_private.review_source_v1(ref);
  IF s->>'valid'<>'true' OR s->>'action'<>r.action_key OR s->>'owner'<>r.owner_member_id OR (s->>'active')::int<1
   OR (p_decide AND s->>'pending'<>'true') THEN RETURN false; END IF;
  doc:=s->'document';
 ELSIF r.action_key='orders.operations.purchase_requisition' AND r.subject_key ~ '^pr:[1-9][0-9]{0,9}$' THEN
  IF NOT erp_approvals_private.pr_access_v1(p_member,p_decide)
   OR NOT erp_approvals_private.notification_business_page_v1(p_member,ARRAY['operationsorders','requestedorders'],false) THEN RETURN false; END IF;
  doc:=erp_approvals_private.pr_source_v1(split_part(r.subject_key,':',2));
 ELSIF r.action_key='orders.maintenance.close' AND r.subject_key ~ '^maintenance-report:[1-9][0-9]{0,9}$' THEN
  IF NOT erp_approvals_private.maintenance_report_access_v1(p_member,p_decide)
   OR NOT erp_approvals_private.notification_business_page_v1(p_member,ARRAY['maintenanceorders'],false) THEN RETURN false; END IF;
  doc:=erp_approvals_private.maintenance_report_source_v1(split_part(r.subject_key,':',2));
 ELSIF r.action_key='preparing.stage_close' AND r.subject_key ~ '^stage-closure:[a-f0-9-]{36}:(intake|testing|warehouse|production|boxes|cartons)$' THEN
  ref:=split_part(r.subject_key,':',2);stage:=split_part(r.subject_key,':',3);
  IF NOT erp_approvals_private.preparing_stage_approval_access_v1(p_member,stage,p_decide) THEN RETURN false; END IF;
  doc:=erp_approvals_private.preparing_stage_approval_source_v1(ref,stage);
 ELSIF r.action_key='expenses.settlement' AND r.subject_key ~ '^expense-settlement:[A-Za-z0-9_-]{1,128}$' THEN
  doc:=erp_approvals_private.expense_settlement_source_v1(split_part(r.subject_key,':',2));
  IF doc->>'sourceOwner' IS DISTINCT FROM r.owner_member_id OR NOT erp_approvals_private.expense_settlement_access_v1(p_member,r.owner_member_id,p_decide) THEN RETURN false; END IF;
 ELSIF r.action_key='events.confirmation' AND r.subject_key ~ '^event-confirmation:[a-f0-9-]{36}$' THEN
  IF NOT erp_approvals_private.event_confirmation_access_v1(p_member,CASE WHEN p_decide THEN 'decide' ELSE 'read' END) THEN RETURN false; END IF;
  s:=erp_approvals_private.event_confirmation_source_v1(split_part(r.subject_key,':',2));doc:=s->'material';
  IF doc->>'sourceOwner' IS DISTINCT FROM r.owner_member_id OR (p_decide AND s->>'eventStatus' NOT IN ('submitted','in_progress')) THEN RETURN false; END IF;
 ELSE RETURN false;
 END IF;
 RETURN coalesce(doc IS NOT NULL AND r.document_revision=erp_approvals_private.revision_v1(r.owner_member_id,doc),false);
END $$;

-- The actor is supplied by a verified server session, never a client-selected user.
CREATE OR REPLACE FUNCTION public.erp_approval_notification_settings_v1(p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE cfg jsonb; admin boolean; directory jsonb:='[]'::jsonb; routes jsonb:='[]'::jsonb;
BEGIN
 IF NOT erp_approvals_private.notification_access_v1(p_actor,false) THEN RETURN erp_approvals_private.error_v1('forbidden'); END IF;
 SELECT jsonb_build_object('enabled',enabled,'inApp',in_app,'push',push,'email',email,'reminderHours',reminder_hours,
  'escalationHours',escalation_hours,'shareEscalation',share_escalation,'receiveEscalation',receive_escalation)
  INTO cfg FROM erp_approvals_private.notification_settings WHERE member_id=p_actor;
 admin:=erp_approvals_private.notification_admin_v1(p_actor);
 IF admin THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]'::jsonb) INTO directory
  FROM (SELECT m.id::text AS id,left(coalesce(nullif(to_jsonb(m)->>'name',''),m.id::text),120) AS name
   FROM public.team_members m WHERE erp_approvals_private.notification_page_v1(m.id::text,false)
    AND erp_approvals_private.notification_access_v1(m.id::text,false) ORDER BY m.id::text LIMIT 500) q;
  SELECT coalesce(jsonb_agg(jsonb_build_object('approver',r.approver_member_id,'manager',r.manager_member_id) ORDER BY r.approver_member_id),'[]'::jsonb)
   INTO routes FROM erp_approvals_private.notification_manager_routes r
   WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(directory) m WHERE m->>'id'=r.approver_member_id)
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(directory) m WHERE m->>'id'=r.manager_member_id);
 END IF;
 RETURN jsonb_build_object('ok',true,'settings',coalesce(cfg,'{"enabled":false,"inApp":true,"push":false,"email":false,"reminderHours":24,"escalationHours":48,"shareEscalation":false,"receiveEscalation":false}'::jsonb),
  'canEdit',erp_approvals_private.notification_access_v1(p_actor,true),'canManage',admin,'members',directory,'routes',routes);
END $$;
CREATE OR REPLACE FUNCTION public.erp_approval_notification_save_v1(p_actor text,p_enabled boolean,p_in_app boolean,p_push boolean,p_email boolean,
 p_reminder integer,p_escalation integer,p_share boolean,p_receive boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT erp_approvals_private.notification_access_v1(p_actor,true) THEN RETURN erp_approvals_private.error_v1('forbidden'); END IF;
 IF p_enabled IS NULL OR p_in_app IS NULL OR p_push IS NULL OR p_email IS NULL OR p_share IS NULL OR p_receive IS NULL
 OR p_reminder IS NULL OR p_escalation IS NULL OR p_reminder NOT IN (12,24,48) OR p_escalation NOT IN (24,48,72,96)
 OR p_escalation<=p_reminder OR (p_enabled AND NOT (p_in_app OR p_push OR p_email)) THEN RETURN erp_approvals_private.error_v1('invalid_settings'); END IF;
 INSERT INTO erp_approvals_private.notification_settings(member_id,enabled,in_app,push,email,reminder_hours,escalation_hours,share_escalation,receive_escalation)
 VALUES(p_actor,p_enabled,p_in_app,p_push,p_email,p_reminder,p_escalation,p_share,p_receive)
 ON CONFLICT(member_id) DO UPDATE SET enabled=excluded.enabled,in_app=excluded.in_app,push=excluded.push,email=excluded.email,
 reminder_hours=excluded.reminder_hours,escalation_hours=excluded.escalation_hours,share_escalation=excluded.share_escalation,receive_escalation=excluded.receive_escalation,
 activated_at=CASE WHEN excluded.enabled AND NOT notification_settings.enabled THEN clock_timestamp() ELSE notification_settings.activated_at END,
 updated_at=clock_timestamp();
 RETURN jsonb_build_object('ok',true);
END $$;
CREATE OR REPLACE FUNCTION public.erp_approval_notification_manager_v1(p_actor text,p_approver text,p_manager text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT erp_approvals_private.notification_admin_v1(p_actor) THEN RETURN erp_approvals_private.error_v1('forbidden'); END IF;
 IF NOT coalesce(p_approver ~ '^[A-Za-z0-9_-]{1,128}$',false) THEN RETURN erp_approvals_private.error_v1('invalid_settings'); END IF;
 IF p_manager IS NULL THEN
  DELETE FROM erp_approvals_private.notification_manager_routes WHERE approver_member_id=p_approver;
 ELSIF p_manager=p_approver OR NOT erp_approvals_private.notification_access_v1(p_approver,false)
    OR NOT erp_approvals_private.notification_access_v1(p_manager,false) THEN
  RETURN erp_approvals_private.error_v1('invalid_settings');
 ELSE
  INSERT INTO erp_approvals_private.notification_manager_routes(approver_member_id,manager_member_id,configured_by)
  VALUES(p_approver,p_manager,p_actor) ON CONFLICT(approver_member_id)
   DO UPDATE SET manager_member_id=excluded.manager_member_id,configured_by=excluded.configured_by,updated_at=clock_timestamp();
 END IF;
 RETURN jsonb_build_object('ok',true);
END $$;

CREATE OR REPLACE FUNCTION erp_approvals_private.notification_ready_since_v1(r erp_approvals_private.requests,p_member text)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT greatest(r.created_at,CASE WHEN r.workflow_mode='sequential' THEN (
 SELECT max(d.decided_at) FROM erp_approvals_private.assignments a
 JOIN erp_approvals_private.assignments earlier ON earlier.request_id=a.request_id AND earlier.ordinal<a.ordinal
 JOIN erp_approvals_private.decisions d ON d.request_id=earlier.request_id AND d.actor_member_id=earlier.member_id AND d.decision='approve'
 WHERE a.request_id=r.id AND a.member_id=p_member) ELSE NULL END)
$$;
CREATE OR REPLACE FUNCTION erp_approvals_private.notification_enqueue_v1(p_request bigint,p_recipient text,p_approver text,p_kind text)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE n integer;
BEGIN
 INSERT INTO erp_approvals_private.notification_outbox(request_id,recipient_id,approver_id,kind,channel)
 SELECT p_request,p_recipient,p_approver,p_kind,c.channel
 FROM erp_approvals_private.notification_settings s
 CROSS JOIN LATERAL (VALUES('in_app',s.in_app),('push',s.push),('email',s.email)) c(channel,enabled)
 WHERE s.member_id=p_recipient AND s.enabled AND c.enabled
 ON CONFLICT(request_id,recipient_id,approver_id,kind,channel) DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;

-- Bounded keyset scan over opted-in cycles only. New assignments to a
-- sequential step start their own clock when prior approvers finish.
CREATE OR REPLACE FUNCTION public.erp_approval_notification_plan_v1()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r erp_approvals_private.requests%ROWTYPE; cfg erp_approvals_private.notification_settings%ROWTYPE;
 manager_cfg erp_approvals_private.notification_settings%ROWTYPE; cursor_id bigint; ready timestamptz;
 at_time timestamptz:=clock_timestamp(); count_rows integer:=0; created integer:=0;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('erp-approval-notification-plan-v1',0)) THEN
  RETURN jsonb_build_object('ok',true,'created',0,'busy',true);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM erp_approvals_private.notification_settings s WHERE s.enabled) THEN RETURN jsonb_build_object('ok',true,'created',0,'scanned',0); END IF;
 SELECT last_request_id INTO cursor_id FROM erp_approvals_private.notification_scan_state WHERE id=true FOR UPDATE;
 FOR r IN SELECT q.* FROM erp_approvals_private.requests q WHERE q.id>cursor_id AND q.superseded_at IS NULL AND
  ((q.status='pending' AND EXISTS(SELECT 1 FROM erp_approvals_private.assignments a JOIN erp_approvals_private.notification_settings s
     ON s.member_id=a.member_id AND s.enabled WHERE a.request_id=q.id))
   OR (q.status<>'pending' AND q.closed_at>=at_time-interval '7 days' AND EXISTS(
     SELECT 1 FROM erp_approvals_private.notification_settings s WHERE s.member_id=q.owner_member_id AND s.enabled AND q.closed_at>=s.activated_at)))
  ORDER BY q.id LIMIT 25 LOOP
  cursor_id:=r.id;count_rows:=count_rows+1;
  IF r.status='pending' THEN
   FOR cfg IN SELECT s.* FROM erp_approvals_private.assignments a JOIN erp_approvals_private.notification_settings s ON s.member_id=a.member_id
    WHERE a.request_id=r.id AND s.enabled AND erp_approvals_private.can_decide_v1(r.id,s.member_id) ORDER BY s.member_id LOOP
    IF NOT erp_approvals_private.notification_source_v1(r,cfg.member_id,true) THEN CONTINUE; END IF;
    ready:=greatest(cfg.activated_at,erp_approvals_private.notification_ready_since_v1(r,cfg.member_id));
    created:=created+erp_approvals_private.notification_enqueue_v1(r.id,cfg.member_id,cfg.member_id,'initial');
    IF at_time>=ready+make_interval(hours=>cfg.reminder_hours) THEN
     created:=created+erp_approvals_private.notification_enqueue_v1(r.id,cfg.member_id,cfg.member_id,'reminder');
    END IF;
    IF cfg.share_escalation AND at_time>=ready+make_interval(hours=>cfg.escalation_hours) THEN
     SELECT s.* INTO manager_cfg FROM erp_approvals_private.notification_manager_routes m
      JOIN erp_approvals_private.notification_settings s ON s.member_id=m.manager_member_id
      WHERE m.approver_member_id=cfg.member_id AND s.enabled AND s.receive_escalation;
     IF FOUND AND erp_approvals_private.notification_access_v1(manager_cfg.member_id,false) THEN
      created:=created+erp_approvals_private.notification_enqueue_v1(r.id,manager_cfg.member_id,cfg.member_id,'escalation');
     END IF;
    END IF;
   END LOOP;
  ELSE
   SELECT s.* INTO cfg FROM erp_approvals_private.notification_settings s WHERE s.member_id=r.owner_member_id AND s.enabled AND r.closed_at>=s.activated_at;
   IF FOUND AND erp_approvals_private.notification_source_v1(r,r.owner_member_id,false) THEN
    created:=created+erp_approvals_private.notification_enqueue_v1(r.id,r.owner_member_id,r.owner_member_id,'outcome');
   END IF;
  END IF;
 END LOOP;
 UPDATE erp_approvals_private.notification_scan_state SET last_request_id=CASE WHEN count_rows<25 THEN 0 ELSE cursor_id END WHERE id=true;
 RETURN jsonb_build_object('ok',true,'created',created,'scanned',count_rows);
END $$;

-- Atomic leases and unique keys make repeated or overlapping runs safe.
CREATE OR REPLACE FUNCTION public.erp_approval_notification_claim_v1(p_limit integer DEFAULT 8)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 UPDATE erp_approvals_private.notification_outbox SET state='failed',finished_at=clock_timestamp(),lease_token=NULL,lease_until=NULL
 WHERE state='processing' AND lease_until<=clock_timestamp() AND attempts>=5;
 WITH chosen AS (
 SELECT id FROM erp_approvals_private.notification_outbox WHERE attempts<5 AND
  ((state='pending' AND next_attempt_at<=clock_timestamp()) OR (state='processing' AND lease_until<=clock_timestamp()))
  ORDER BY next_attempt_at,id LIMIT greatest(1,least(coalesce(p_limit,8),12)) FOR UPDATE SKIP LOCKED
 ), claimed AS (
 UPDATE erp_approvals_private.notification_outbox e SET state='processing',attempts=e.attempts+1,lease_token=gen_random_uuid(),
  lease_until=clock_timestamp()+interval '3 minutes' FROM chosen c WHERE e.id=c.id
 RETURNING e.id::text,e.lease_token::text,e.channel
 ) SELECT coalesce(jsonb_agg(to_jsonb(claimed)),'[]'::jsonb) INTO result FROM claimed;
 RETURN result;
END $$;

-- Revalidate immediately before each channel delivery. A manager is notified
-- only about their configured direct report; no document/record metadata or
-- deep link is shared with them and the route grants no approval rights.
CREATE OR REPLACE FUNCTION public.erp_approval_notification_current_v1(p_id text,p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE e erp_approvals_private.notification_outbox%ROWTYPE; r erp_approvals_private.requests%ROWTYPE;
 cfg erp_approvals_private.notification_settings%ROWTYPE; approver_cfg erp_approvals_private.notification_settings%ROWTYPE;
 title text; body text; dest text:='/next/approvals'; person text; ready timestamptz;
BEGIN
 SELECT * INTO e FROM erp_approvals_private.notification_outbox WHERE id::text=p_id AND lease_token::text=p_token
  AND state='processing' AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false); END IF;
 SELECT * INTO cfg FROM erp_approvals_private.notification_settings WHERE member_id=e.recipient_id AND enabled;
 IF NOT FOUND OR NOT erp_approvals_private.notification_access_v1(e.recipient_id,false)
  OR NOT (CASE e.channel WHEN 'in_app' THEN cfg.in_app WHEN 'push' THEN cfg.push ELSE cfg.email END) THEN RETURN jsonb_build_object('ok',false); END IF;
 SELECT * INTO r FROM erp_approvals_private.requests WHERE id=e.request_id AND superseded_at IS NULL;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false); END IF;
 IF e.kind='outcome' THEN
  IF r.closed_at<cfg.activated_at OR r.closed_at<clock_timestamp()-interval '7 days' OR NOT erp_approvals_private.notification_source_v1(r,e.recipient_id,false) THEN RETURN jsonb_build_object('ok',false); END IF;
  title:=CASE r.status WHEN 'approved' THEN 'Approval completed' WHEN 'returned' THEN 'Approval returned for revision' ELSE 'Approval rejected' END;
  body:='A request you submitted has a recorded decision. Open Approvals Center to review it.';
 ELSE
  SELECT * INTO approver_cfg FROM erp_approvals_private.notification_settings WHERE member_id=e.approver_id AND enabled;
  IF NOT FOUND OR NOT erp_approvals_private.notification_source_v1(r,e.approver_id,true) THEN RETURN jsonb_build_object('ok',false); END IF;
  ready:=greatest(approver_cfg.activated_at,erp_approvals_private.notification_ready_since_v1(r,e.approver_id));
  IF e.kind='escalation' THEN
   IF NOT cfg.receive_escalation OR NOT approver_cfg.share_escalation
    OR NOT EXISTS(SELECT 1 FROM erp_approvals_private.notification_manager_routes m WHERE m.approver_member_id=e.approver_id AND m.manager_member_id=e.recipient_id)
    THEN RETURN jsonb_build_object('ok',false); END IF;
   IF clock_timestamp()<ready+make_interval(hours=>approver_cfg.escalation_hours) THEN RETURN jsonb_build_object('ok',false,'defer',true); END IF;
   SELECT left(coalesce(nullif(to_jsonb(m)->>'name',''),'A configured direct report'),120) INTO person FROM public.team_members m WHERE m.id::text=e.approver_id;
   title:='Overdue approval · Manager follow-up';
   body:=coalesce(person,'A configured direct report')||' has an overdue approval. Please follow up; no approval authority has been transferred.';
   dest:='/next/approvals/notifications';
  ELSIF e.recipient_id<>e.approver_id THEN RETURN jsonb_build_object('ok',false);
  ELSIF e.kind='reminder' THEN
   IF clock_timestamp()<ready+make_interval(hours=>approver_cfg.reminder_hours) THEN RETURN jsonb_build_object('ok',false,'defer',true); END IF;
   title:='Approval reminder';body:='An approval is still waiting for your decision. Open Approvals Center to review it.';
  ELSE
   title:='Approval requested';body:='A saved request is ready for your review. Open Approvals Center to review it.';
  END IF;
 END IF;
 RETURN jsonb_build_object('ok',true,'recipient',e.recipient_id,'channel',e.channel,'title',title,'body',body,'url',dest,'createdAt',e.created_at);
END $$;

CREATE OR REPLACE FUNCTION public.erp_approval_notification_finish_v1(p_id text,p_token text,p_outcome text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n integer;
BEGIN
 IF p_outcome NOT IN ('sent','skipped','retry','defer') OR p_outcome IS NULL THEN RETURN false; END IF;
 UPDATE erp_approvals_private.notification_outbox SET
  state=CASE WHEN p_outcome IN ('sent','skipped') THEN p_outcome WHEN p_outcome='defer' OR attempts<5 THEN 'pending' ELSE 'failed' END,
  attempts=CASE WHEN p_outcome='defer' THEN greatest(0,attempts-1) ELSE attempts END,
  next_attempt_at=clock_timestamp()+CASE WHEN p_outcome='defer' THEN interval '30 minutes' ELSE interval '10 minutes' END,
  finished_at=CASE WHEN p_outcome IN ('sent','skipped') OR (p_outcome='retry' AND attempts>=5) THEN clock_timestamp() ELSE NULL END,
  lease_token=NULL,lease_until=NULL WHERE id::text=p_id AND lease_token::text=p_token AND state='processing' AND lease_until>clock_timestamp();
 GET DIAGNOSTICS n=ROW_COUNT;RETURN n=1;
END $$;

-- Private functions and tables are inaccessible through client roles. Public
-- RPCs are for trusted server/cron callers only; no direct browser RPC.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) AS args
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE (n.nspname='erp_approvals_private' AND p.proname ~ '^notification_.*_v1$')
    OR (n.nspname='public' AND p.proname ~ '^erp_approval_notification_.*_v1$') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s) FROM PUBLIC,anon,authenticated,service_role',f.nspname,f.proname,f.args);
  IF f.nspname='public' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%I(%s) TO service_role',f.nspname,f.proname,f.args); END IF;
 END LOOP;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
