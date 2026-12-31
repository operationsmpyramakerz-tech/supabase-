-- One-time rollout for ALL existing saved profiles. Only the Email channel
-- changes; users can turn it off afterwards and rerunning will NOT reset it.
-- New/missing profiles use app defaults (plus the DB default below).
BEGIN;
DO $check$ BEGIN
 IF to_regclass('public.notification_preferences') IS NULL OR NOT EXISTS(
  SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='notification_preferences'
    AND column_name='settings' AND data_type IN ('json','jsonb')
 ) OR NOT EXISTS(
  SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='notification_preferences' AND column_name='updated_at'
 ) THEN RAISE EXCEPTION 'Expected public.notification_preferences(settings JSON/JSONB, updated_at) not found. Check the configured preference table before applying.';
 END IF;
END $check$;

CREATE SCHEMA IF NOT EXISTS erp_notification_preferences_private;
REVOKE ALL ON SCHEMA erp_notification_preferences_private FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE IF NOT EXISTS erp_notification_preferences_private.applied_migrations (
 migration_key text PRIMARY KEY,
 applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE erp_notification_preferences_private.applied_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE erp_notification_preferences_private.applied_migrations FROM PUBLIC,anon,authenticated,service_role;

-- Retain the old In-App, Push, digest, quiet hours, and SLA sub-type defaults.
ALTER TABLE public.notification_preferences ALTER COLUMN settings SET DEFAULT
'{"channels":{"orders":{"in_app":true,"push":true,"email":true},"sla":{"in_app":false,"push":false,"email":true},"tasks":{"in_app":true,"push":true,"email":true},"maintenance":{"in_app":true,"push":true,"email":true},"events":{"in_app":true,"push":true,"email":true},"expenses":{"in_app":true,"push":false,"email":true},"stock":{"in_app":true,"push":false,"email":true},"system":{"in_app":true,"push":true,"email":true},"other":{"in_app":true,"push":false,"email":true}},"sla_alerts":{"warning":true,"overdue":true,"follow_up":false,"share_escalation":false,"receive_escalation":false},"digest":"daily","quiet_hours":{"enabled":false,"start":"21:00","end":"08:00","timezone":"Africa/Cairo"}}'::jsonb;

DO $rollout$
DECLARE applied boolean; changed integer;
BEGIN
 INSERT INTO erp_notification_preferences_private.applied_migrations(migration_key)
 VALUES ('2026-12-31-email-defaults-v1') ON CONFLICT DO NOTHING RETURNING true INTO applied;
 IF applied IS DISTINCT FROM true THEN
  RAISE NOTICE 'Email default rollout was previously applied. Current user choices preserved.';
  RETURN;
 END IF;
 -- One transaction; lock rows during UPDATE. Build solely from the current
 -- saved settings, not stale exported snapshots. Unknown settings keys stay.
 UPDATE public.notification_preferences p
 SET settings = jsonb_set(
     CASE WHEN jsonb_typeof(p.settings::jsonb)='object' THEN p.settings::jsonb ELSE '{}'::jsonb END,
     '{channels}',
     (CASE WHEN jsonb_typeof(p.settings::jsonb->'channels')='object' THEN p.settings::jsonb->'channels' ELSE '{}'::jsonb END)
     || (SELECT jsonb_object_agg(category,
       (CASE WHEN jsonb_typeof(p.settings::jsonb->'channels'->category)='object'
        THEN p.settings::jsonb->'channels'->category ELSE '{}'::jsonb END) || '{"email":true}'::jsonb)
       FROM unnest(ARRAY['orders','sla','tasks','maintenance','events','expenses','stock','system','other']) category),
     true),
     updated_at=clock_timestamp()
 WHERE EXISTS (SELECT 1 FROM unnest(ARRAY['orders','sla','tasks','maintenance','events','expenses','stock','system','other']) c
               WHERE p.settings::jsonb->'channels'->c->'email' IS DISTINCT FROM 'true'::jsonb);
 GET DIAGNOSTICS changed = ROW_COUNT;
 RAISE NOTICE 'Enabled Email for % existing saved profiles. No extra notification was queued by this migration.',changed;
END $rollout$;
NOTIFY pgrst,'reload schema';
COMMIT;
