begin;
-- Day-level role snapshots, event-level email delivery, authenticated responses.
-- Existing shift requests, legacy invitation records and station allocations are retained.
create table if not exists public.erp_event_role_publications (
 event_id uuid not null references public.events(id) on delete cascade,
 duty_date date not null,
 role_key text not null,
 role_label text not null,
 needed integer not null check(needed between 1 and 100),
 unit_cost numeric(12,2) not null check(unit_cost between 0 and 1000000),
 published_at timestamptz not null default now(),
 published_by text not null,
 primary key(event_id,duty_date,role_key)
);
create table if not exists public.erp_event_role_emails (
 event_id uuid not null references public.events(id) on delete cascade,
 member_id uuid not null,
 recipient_name text not null,
 email text not null,
 delivery text not null default 'sending' check(delivery in ('sending','sent','not_sent','unconfirmed')),
 issued_at timestamptz not null default now(),
 receipt_hash text not null unique check(receipt_hash ~ '^[0-9a-f]{64}$'),
 sent_by text not null,
 primary key(event_id,member_id),
 unique(event_id,email)
);
alter table public.erp_event_day_invites add column if not exists portal_response boolean not null default false;
alter table public.erp_event_day_invites add column if not exists accepted_unit_cost numeric(12,2);
alter table public.erp_event_role_publications enable row level security;
alter table public.erp_event_role_emails enable row level security;
revoke all on public.erp_event_role_publications,public.erp_event_role_emails from public,anon,authenticated,service_role;
grant select(event_id,member_id,recipient_name,email,delivery,issued_at) on public.erp_event_role_emails to service_role;
grant select(portal_response,accepted_unit_cost) on public.erp_event_day_invites to service_role;

create or replace function public.erp_event_role_plan_v1(p_event uuid)
returns table(duty_date date,role_key text,role_label text,needed int,unit_cost numeric)
language sql stable security definer set search_path=pg_catalog,public as $$
 select n.duty_date,n.role,case n.role when 'instructor' then 'Instructors' when 'usher' then 'Ushers'
 when 'organizer' then 'Organizers' else r.label end,n.needed,n.unit_cost
 from public.erp_event_staffing_needs n join public.events e on e.id=n.event_id
 left join public.erp_event_staffing_daily_roles r on r.event_id=n.event_id and 'daily:'||r.id::text=n.role
 where n.event_id=p_event and n.needed>0 and e.is_archived is not true and e.status::text in ('submitted','in_progress')
 and n.duty_date between (e.event_start_date at time zone 'Africa/Cairo')::date
 and (coalesce(e.event_end_date,e.event_start_date) at time zone 'Africa/Cairo')::date
 and n.duty_date >= (now() at time zone 'Africa/Cairo')::date;
$$;
create or replace function public.erp_event_role_publication_status_v1(p_event uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 with plan as(select coalesce(jsonb_agg(to_jsonb(p) order by p.duty_date,p.role_key),'[]') as rows from public.erp_event_role_plan_v1(p_event) p),
 published as(select coalesce(jsonb_agg(jsonb_build_object('duty_date',r.duty_date,'role_key',r.role_key,'role_label',r.role_label,'needed',r.needed,'unit_cost',r.unit_cost) order by r.duty_date,r.role_key),'[]') as rows
 from public.erp_event_role_publications r join public.events e on e.id=r.event_id
 where r.event_id=p_event and e.is_archived is not true and e.status::text in ('submitted','in_progress')
 and r.duty_date between (e.event_start_date at time zone 'Africa/Cairo')::date and (coalesce(e.event_end_date,e.event_start_date) at time zone 'Africa/Cairo')::date
 and r.duty_date >= (now() at time zone 'Africa/Cairo')::date)
 select jsonb_build_object('published',jsonb_array_length(published.rows)>0,'current',plan.rows=published.rows and jsonb_array_length(plan.rows)>0,
 'ready',jsonb_array_length(plan.rows)>0 and not exists(select 1 from jsonb_array_elements(plan.rows) x where x->>'unit_cost' is null or x->>'role_label' is null),
 'roles',published.rows,'revision',encode(sha256(convert_to(plan.rows::text,'UTF8')),'hex'))
 from plan,published;
$$;
create or replace function public.erp_event_role_publish_v1(p_event uuid,p_actor text,p_revision text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare state jsonb;
begin
 if coalesce(length(trim(p_actor)),0) not between 1 and 120 then raise exception using errcode='22023',message='Invalid publisher.'; end if;
 perform 1 from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
 state:=public.erp_event_role_publication_status_v1(p_event);
 if (state->>'ready')::boolean is not true or state->>'revision' is distinct from p_revision then
  raise exception using errcode='23514',message='Review the current required roles and costs before publishing.'; end if;
 -- Do not remove existing commitments or silently change the agreed fee.
 if exists(select 1 from public.erp_event_day_invites i
 left join public.erp_event_role_plan_v1(p_event) p on p.duty_date=i.duty_date and p.role_key=i.role_key
 where i.event_id=p_event and i.reply='accepted' and i.portal_response and i.duty_date >= (now() at time zone 'Africa/Cairo')::date
 and (p.role_key is null or p.unit_cost is distinct from i.accepted_unit_cost or p.needed < (
 select count(*) from public.erp_event_day_invites j where j.event_id=p_event and j.duty_date=i.duty_date and j.role_key=i.role_key and j.reply='accepted')))
 then raise exception using errcode='23514',message='Published terms cannot remove or change confirmed roles. Keep agreed fees and accepted headcount.'; end if;
 delete from public.erp_event_role_publications where event_id=p_event and duty_date >= (now() at time zone 'Africa/Cairo')::date;
 insert into public.erp_event_role_publications(event_id,duty_date,role_key,role_label,needed,unit_cost,published_by)
 select p_event,p.duty_date,p.role_key,p.role_label,p.needed,p.unit_cost,p_actor from public.erp_event_role_plan_v1(p_event) p;
 return public.erp_event_role_publication_status_v1(p_event);
end;
$$;

create or replace function public.erp_event_role_email_issue_v1(p_event uuid,p_member uuid,p_email text,p_hash text,p_actor text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.event_team_members%rowtype; changed uuid; address text; state jsonb;
begin
 if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or coalesce(length(trim(p_actor)),0) not between 1 and 120 then
 raise exception using errcode='22023',message='Invalid invitation.'; end if;
 perform 1 from public.events where id=p_event for update;
 state:=public.erp_event_role_publication_status_v1(p_event);
 if (state->>'published')::boolean is not true or (state->>'current')::boolean is not true then
 raise exception using errcode='23514',message='Publish the current roles first.'; end if;
 select * into m from public.event_team_members where id=p_member;
 address:=lower(trim(m.email));
 if m.is_active is distinct from true or address is distinct from lower(trim(p_email)) or address is null
 or length(address)>220 or address !~ '^[^[:space:]@<>,;"]+@[^[:space:]@<>,;"]+\.[^[:space:]@<>,;"]+$' then
 raise exception using errcode='23514',message='Member email or membership changed.'; end if;
 begin
 insert into public.erp_event_role_emails(event_id,member_id,recipient_name,email,receipt_hash,sent_by)
 values(p_event,p_member,coalesce(nullif(trim(m.name),''),'Team member'),address,p_hash,p_actor)
 on conflict(event_id,member_id) do update set recipient_name=excluded.recipient_name,email=excluded.email,receipt_hash=excluded.receipt_hash,
 sent_by=excluded.sent_by,issued_at=now(),delivery='sending' where erp_event_role_emails.delivery='not_sent'
 returning member_id into changed;
 exception when unique_violation then return false; end;
 return changed is not null;
end;
$$;
create or replace function public.erp_event_role_email_mark_v1(p_hash text,p_delivery text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if p_delivery not in ('sent','unconfirmed','not_sent') or p_delivery is null then raise exception using errcode='22023',message='Invalid delivery.'; end if;
 update public.erp_event_role_emails set delivery=p_delivery where receipt_hash=p_hash and delivery='sending';
 return found;
end;
$$;

create or replace function public.erp_event_role_portal_read_v1(p_member uuid,p_from date)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object('slots',coalesce((
 select jsonb_agg(to_jsonb(x) order by x.day,x.event_name,x.role_label) from (
 select p.event_id,p.duty_date as day,p.role_key as role,p.role_label,p.needed,p.unit_cost,
 e.event_name,coalesce(to_jsonb(e)->>'organization_name',e.venue_name) as venue_name,e.governorate,
 to_jsonb(e)->>'event_code' as event_code,to_jsonb(e)->>'event_type' as event_type,
 e.event_start_date as event_start,e.event_end_date as event_end,
 greatest(0,p.needed-(select count(*) from public.erp_event_day_invites i
 where i.event_id=p.event_id and i.duty_date=p.duty_date and i.role_key=p.role_key and i.reply='accepted')) as remaining,
 coalesce((select jsonb_agg(z->>'title') from jsonb_array_elements(case when jsonb_typeof(to_jsonb(e.projects))='array' then to_jsonb(e.projects) else '[]'::jsonb end) z where z->>'title' is not null),'[]') as stations,
 coalesce((select jsonb_agg(jsonb_build_object('label',s.label,'start',to_char(s.starts_at,'HH24:MI'),'end',to_char(s.ends_at,'HH24:MI')) order by s.starts_at)
 from public.erp_event_agenda_slots s where s.event_id=p.event_id and s.duty_date=p.duty_date),'[]') as agenda
 from public.erp_event_role_publications p join public.events e on e.id=p.event_id
 where e.is_archived is not true and e.status::text in ('submitted','in_progress')
 and p.duty_date between (e.event_start_date at time zone 'Africa/Cairo')::date and (coalesce(e.event_end_date,e.event_start_date) at time zone 'Africa/Cairo')::date
 and p.duty_date>=greatest(p_from,(now() at time zone 'Africa/Cairo')::date) and p.duty_date<p_from+interval '1 month'
 ) x),'[]'),'applications',coalesce((
 select jsonb_agg(to_jsonb(y) order by y.day desc,y.event_name) from (
 select i.event_id||':'||i.duty_date as id,i.event_id,i.duty_date as day,i.role_key as role,i.role_label,i.accepted_unit_cost as unit_cost,
 e.event_name,case when e.is_archived is true or e.status::text='cancelled' then 'cancelled' else i.reply end as status
 from public.erp_event_day_invites i join public.events e on e.id=i.event_id
 where i.member_id=p_member and i.reply in ('accepted','declined')
 )y),'[]'));
$$;
create or replace function public.erp_event_role_portal_reply_v1(p_event uuid,p_day date,p_member uuid,p_role text,p_cost numeric,p_reply text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare ev public.events%rowtype; m public.event_team_members%rowtype; chosen public.erp_event_role_publications%rowtype;
 existing public.erp_event_day_invites%rowtype; token text; mail text;
begin
 select * into ev from public.events where id=p_event for update;
 if not found or ev.is_archived is true or ev.status::text not in ('submitted','in_progress')
 or p_day is null or p_day < (now() at time zone 'Africa/Cairo')::date
 or p_day not between (ev.event_start_date at time zone 'Africa/Cairo')::date and (coalesce(ev.event_end_date,ev.event_start_date) at time zone 'Africa/Cairo')::date
 or not exists(select 1 from public.erp_event_role_publications where event_id=p_event and duty_date=p_day)
 then raise exception using errcode='23514',message='This event day is not open.'; end if;
 select * into m from public.event_team_members where id=p_member for share;
 if not found or m.is_active is distinct from true then raise exception using errcode='23514',message='Membership is inactive.'; end if;
 if p_reply is null or p_reply not in ('accepted','declined') then raise exception using errcode='22023',message='Invalid response.'; end if;
 select * into existing from public.erp_event_day_invites where event_id=p_event and duty_date=p_day and member_id=p_member for update;
 if existing.reply='accepted' and existing.role_key is not null then
  if p_reply='accepted' and existing.role_key=p_role then return jsonb_build_object('saved',true,'reply','accepted'); end if;
  raise exception using errcode='23514',message='You already accepted a role for this day.';
 end if;
 if p_reply='accepted' then
 select * into chosen from public.erp_event_role_publications where event_id=p_event and duty_date=p_day and role_key=p_role;
 if not found or chosen.unit_cost is distinct from p_cost then raise exception using errcode='23514',message='Role or fee changed. Refresh and choose again.'; end if;
 if (select count(*) from public.erp_event_day_invites where event_id=p_event and duty_date=p_day and role_key=p_role and reply='accepted')>=chosen.needed then
 raise exception using errcode='23514',message='This role is full. Choose another role.'; end if;
 end if;
 token:=encode(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),'hex');
 mail:=lower(trim(m.email));
 if mail is null or mail='' then raise exception using errcode='23514',message='Update your email before responding.'; end if;
 insert into public.erp_event_day_invites(event_id,duty_date,member_id,recipient_name,email,token_hash,delivery,reply,sent_by,replied_at,role_key,role_label,portal_response,accepted_unit_cost)
 values(p_event,p_day,p_member,coalesce(nullif(trim(m.name),''),'Team member'),mail,token,'not_sent',p_reply,'member-portal',now(),chosen.role_key,chosen.role_label,true,chosen.unit_cost)
 on conflict(event_id,duty_date,member_id) do update set reply=excluded.reply,replied_at=now(),role_key=excluded.role_key,role_label=excluded.role_label,
 portal_response=true,accepted_unit_cost=excluded.accepted_unit_cost,token_hash=excluded.token_hash;
 return jsonb_build_object('saved',true,'reply',p_reply);
end;
$$;
revoke all on function public.erp_event_role_plan_v1(uuid),public.erp_event_role_publication_status_v1(uuid),
 public.erp_event_role_publish_v1(uuid,text,text),public.erp_event_role_email_issue_v1(uuid,uuid,text,text,text),
 public.erp_event_role_email_mark_v1(text,text),public.erp_event_role_portal_read_v1(uuid,date),
 public.erp_event_role_portal_reply_v1(uuid,date,uuid,text,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.erp_event_role_publication_status_v1(uuid),public.erp_event_role_publish_v1(uuid,text,text),
 public.erp_event_role_email_issue_v1(uuid,uuid,text,text,text),public.erp_event_role_email_mark_v1(text,text),
 public.erp_event_role_portal_read_v1(uuid,date),public.erp_event_role_portal_reply_v1(uuid,date,uuid,text,numeric,text) to service_role;
notify pgrst,'reload schema';
commit;
