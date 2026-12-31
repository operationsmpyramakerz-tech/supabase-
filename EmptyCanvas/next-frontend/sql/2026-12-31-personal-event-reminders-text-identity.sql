-- Existing ERP team_members uses text IDs (including legacy IDs).
-- Retain all reminder rows, schedules, leases and existing cron registration.
BEGIN;
CREATE TABLE IF NOT EXISTS public.erp_personal_event_reminders (
 event_id uuid NOT NULL, owner_id text NOT NULL,
 local_at timestamp NOT NULL, repeat_kind text NOT NULL CHECK (repeat_kind IN ('once','daily','weekly')),
 next_at timestamptz NOT NULL, state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','sent','cancelled')),
 lease_token uuid, lease_until timestamptz, retry_at timestamptz,
 attempts integer NOT NULL DEFAULT 0, last_sent_at timestamptz,
 PRIMARY KEY(event_id,owner_id)
);
CREATE INDEX IF NOT EXISTS erp_event_reminder_due ON public.erp_personal_event_reminders(next_at) WHERE state='active';
ALTER TABLE public.erp_personal_event_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_personal_event_reminders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.erp_personal_event_reminders TO service_role;
CREATE TABLE IF NOT EXISTS public.erp_event_reminder_scheduler (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), secret text NOT NULL
);
ALTER TABLE public.erp_event_reminder_scheduler ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_event_reminder_scheduler FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO public.erp_event_reminder_scheduler(singleton,secret) VALUES(true,gen_random_uuid()::text||gen_random_uuid()::text) ON CONFLICT DO NOTHING;
DROP FUNCTION IF EXISTS public.erp_event_reminder_save(uuid,uuid,timestamp,text);
DROP FUNCTION IF EXISTS public.erp_event_reminder_cancel(uuid,uuid);
DROP FUNCTION IF EXISTS public.erp_event_reminder_current(uuid,uuid,uuid);
DROP FUNCTION IF EXISTS public.erp_event_reminder_finish(uuid,uuid,uuid,text);
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='erp_personal_event_reminders' AND column_name='owner_id' AND data_type='uuid') THEN
   ALTER TABLE public.erp_personal_event_reminders ALTER COLUMN owner_id TYPE text USING owner_id::text;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.erp_event_reminder_save(p_event uuid,p_owner text,p_local timestamp,p_repeat text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_catalog AS $$
DECLARE result jsonb; due timestamptz;
BEGIN
 IF p_event IS NULL OR p_owner IS NULL OR p_owner !~ '^[A-Za-z0-9_-]{1,160}$' OR p_local IS NULL OR p_repeat NOT IN ('once','daily','weekly') THEN RETURN NULL; END IF;
 due:=p_local AT TIME ZONE 'Africa/Cairo';
 IF due<=now() OR due>now()+interval '5 years' OR (due AT TIME ZONE 'Africa/Cairo')<>p_local THEN RETURN NULL; END IF;
 INSERT INTO public.erp_personal_event_reminders(event_id,owner_id,local_at,repeat_kind,next_at)
 VALUES(p_event,p_owner,p_local,p_repeat,due)
 ON CONFLICT(event_id,owner_id) DO UPDATE SET local_at=excluded.local_at,repeat_kind=excluded.repeat_kind,next_at=excluded.next_at,state='active',lease_token=NULL,lease_until=NULL,retry_at=NULL,attempts=0
 RETURNING jsonb_build_object('local_at',local_at,'repeat_kind',repeat_kind,'next_at',next_at,'state',state,'last_sent_at',last_sent_at) INTO result;
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION public.erp_event_reminder_cancel(p_event uuid,p_owner text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_catalog AS $$
BEGIN UPDATE public.erp_personal_event_reminders SET state='cancelled',lease_token=NULL,lease_until=NULL WHERE event_id=p_event AND owner_id=p_owner; RETURN FOUND; END $$;
CREATE OR REPLACE FUNCTION public.erp_event_reminder_claim(p_limit integer DEFAULT 8)
RETURNS SETOF public.erp_personal_event_reminders LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_catalog AS $$
 WITH due AS (SELECT event_id,owner_id FROM public.erp_personal_event_reminders
 WHERE state='active' AND next_at<=now() AND (retry_at IS NULL OR retry_at<=now()) AND (lease_until IS NULL OR lease_until<=now())
 ORDER BY next_at LIMIT greatest(1,least(coalesce(p_limit,8),8)) FOR UPDATE SKIP LOCKED)
 UPDATE public.erp_personal_event_reminders r SET lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes'
 FROM due WHERE r.event_id=due.event_id AND r.owner_id=due.owner_id RETURNING r.*;
$$;
CREATE OR REPLACE FUNCTION public.erp_event_reminder_current(p_event uuid,p_owner text,p_lease uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public.erp_personal_event_reminders WHERE event_id=p_event AND owner_id=p_owner AND lease_token=p_lease AND lease_until>now() AND state='active');
$$;
CREATE OR REPLACE FUNCTION public.erp_event_reminder_finish(p_event uuid,p_owner text,p_lease uuid,p_outcome text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_catalog AS $$
DECLARE r public.erp_personal_event_reminders; next_local timestamp; step interval;
BEGIN
 SELECT * INTO r FROM public.erp_personal_event_reminders WHERE event_id=p_event AND owner_id=p_owner AND lease_token=p_lease AND state='active' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_outcome='cancel' THEN
  UPDATE public.erp_personal_event_reminders SET state='cancelled',lease_token=NULL,lease_until=NULL WHERE event_id=p_event AND owner_id=p_owner;
 ELSIF p_outcome='sent' THEN
  IF r.repeat_kind='once' THEN
   UPDATE public.erp_personal_event_reminders SET state='sent',last_sent_at=now(),lease_token=NULL,lease_until=NULL,retry_at=NULL,attempts=0 WHERE event_id=p_event AND owner_id=p_owner;
  ELSE
   step:=CASE WHEN r.repeat_kind='daily' THEN interval '1 day' ELSE interval '7 days' END;
   next_local:=r.local_at+step;
   WHILE next_local AT TIME ZONE 'Africa/Cairo' <= now() LOOP next_local:=next_local+step; END LOOP;
   UPDATE public.erp_personal_event_reminders SET local_at=next_local,next_at=next_local AT TIME ZONE 'Africa/Cairo',last_sent_at=now(),lease_token=NULL,lease_until=NULL,retry_at=NULL,attempts=0 WHERE event_id=p_event AND owner_id=p_owner;
  END IF;
 ELSIF p_outcome='retry' THEN
  UPDATE public.erp_personal_event_reminders SET attempts=attempts+1,retry_at=now()+make_interval(mins=>least(60,5*(attempts+1))),lease_token=NULL,lease_until=NULL WHERE event_id=p_event AND owner_id=p_owner;
 ELSE RETURN false; END IF;
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.erp_event_reminder_save(uuid,text,timestamp,text), public.erp_event_reminder_cancel(uuid,text), public.erp_event_reminder_claim(integer), public.erp_event_reminder_current(uuid,text,uuid), public.erp_event_reminder_finish(uuid,text,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_event_reminder_save(uuid,text,timestamp,text), public.erp_event_reminder_cancel(uuid,text), public.erp_event_reminder_claim(integer), public.erp_event_reminder_current(uuid,text,uuid), public.erp_event_reminder_finish(uuid,text,uuid,text) TO service_role;
CREATE OR REPLACE FUNCTION public.erp_event_reminder_check_scheduler(p_token text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public.erp_event_reminder_scheduler WHERE singleton AND secret=p_token);
$$;
REVOKE ALL ON FUNCTION public.erp_event_reminder_check_scheduler(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_event_reminder_check_scheduler(text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
-- A separate minute scheduler avoids changing the existing daily ERP cron or
-- requiring a paid Vercel cron plan. This step needs pg_cron + pg_net.
-- If unavailable, the application can still use a dedicated external scheduler
-- calling /next/api/cron/event-reminders with the existing CRON_SECRET.
DO $setup$
BEGIN
 BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron;
  CREATE EXTENSION IF NOT EXISTS pg_net;
 EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Event reminders saved, but minute scheduler unavailable: %',SQLERRM;
  RETURN;
 END;
 BEGIN
  PERFORM cron.schedule('erp-personal-event-reminders-v1','* * * * *',
   $job$SELECT net.http_post(url:='https://operation.propyramakerz.com/next/api/cron/event-reminders',
     headers:=jsonb_build_object('Authorization','Bearer '||secret,'Content-Type','application/json'),
     body:='{}'::jsonb,timeout_milliseconds:=55000)
   FROM public.erp_event_reminder_scheduler WHERE singleton AND EXISTS (
      SELECT 1 FROM public.erp_personal_event_reminders WHERE state='active' AND next_at<=now()
      AND (retry_at IS NULL OR retry_at<=now()) AND (lease_until IS NULL OR lease_until<=now())
     );$job$);
  RAISE NOTICE 'Personal event reminder minute scheduler registered.';
 EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Event reminder scheduler not registered: %',SQLERRM;
 END;
END $setup$;

-- Safe verification output: no credentials or reminder data.
CREATE OR REPLACE FUNCTION public.erp_event_reminder_scheduler_status()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_catalog AS $$
DECLARE installed boolean:=false;
BEGIN
 IF to_regclass('cron.job') IS NULL OR to_regnamespace('net') IS NULL THEN RETURN false; END IF;
 EXECUTE 'SELECT EXISTS(SELECT 1 FROM cron.job WHERE jobname=$1 AND active)' INTO installed USING 'erp-personal-event-reminders-v1';
 RETURN installed;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.erp_event_reminder_scheduler_status() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_event_reminder_scheduler_status() TO service_role;
SELECT public.erp_event_reminder_scheduler_status() AS minute_scheduler_registered;
