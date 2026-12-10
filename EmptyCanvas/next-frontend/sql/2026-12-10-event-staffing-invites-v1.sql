begin;

create table if not exists public.erp_event_staffing_invites (
  assignment_id uuid primary key references public.erp_event_staffing_assignments(id) on delete cascade,
  token_hash text unique not null check (token_hash ~ '^[a-f0-9]{64}$'),
  recipient_email text not null check (length(recipient_email) <= 220),
  issued_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > issued_at),
  issued_by text not null,
  delivery text not null default 'sending' check (delivery in ('sending','sent','unconfirmed')),
  responded_at timestamptz,
  response text check (response in ('confirmed','declined')),
  check ((response is null) = (responded_at is null))
);
alter table public.erp_event_staffing_invites enable row level security;
revoke all on public.erp_event_staffing_invites from public, anon, authenticated, service_role;
grant select (assignment_id, delivery, issued_at, expires_at) on public.erp_event_staffing_invites to service_role;

create or replace function public.erp_event_staffing_invite_manage_v1(
 p_event uuid, p_date date, p_assignment uuid, p_action text,
 p_email text, p_hash text, p_actor text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set timezone = 'UTC' as $$
declare
 ev public.events%rowtype;
 a public.erp_event_staffing_assignments%rowtype;
 m public.event_team_members%rowtype;
 inv public.erp_event_staffing_invites%rowtype;
 email_now text;
 issued timestamptz := clock_timestamp();
 expiry timestamptz;
begin
 if coalesce(length(p_actor),0) not between 1 and 120 or p_action is null
    or p_action not in ('review','issue','sent','unconfirmed') then
   raise exception using errcode='22023', message='Invalid invitation request.';
 end if;
 -- Same event/assignment lock order as existing Staffing mutations.
 select * into ev from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002', message='Event not found.'; end if;
 select * into a from public.erp_event_staffing_assignments
   where id=p_assignment and event_id=p_event and duty_date=p_date for update;
 if not found then raise exception using errcode='P0002', message='Assignment not found for this event and day.'; end if;
 if p_action in ('sent','unconfirmed') then
   update public.erp_event_staffing_invites set delivery=p_action
     where assignment_id=a.id and token_hash=p_hash and delivery='sending';
   return jsonb_build_object('recorded',found);
 end if;
 expiry := least(issued + interval '7 days', (a.duty_date + a.starts_at) at time zone 'Africa/Cairo');
 if ev.is_archived is true or ev.status::text='cancelled' or ev.event_start_date is null
   or a.duty_date not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date
   or a.response <> 'pending' or expiry <= issued then
   raise exception using errcode='23514', message='This shift is no longer open for email invitations.';
 end if;
 select * into m from public.event_team_members where id=a.member_id for share;
 if not found or m.is_active is not true then
   raise exception using errcode='23514', message='Activate this member in Event Team before inviting.';
 end if;
 email_now := btrim(coalesce(m.email,''));
 if length(email_now) > 220 or email_now !~ '^[^[:space:]@,<>;"]+@[^[:space:]@,<>;"]+[.][^[:space:]@,<>;"]+$' then
   raise exception using errcode='22023', message='Add a valid email in Event Team before inviting this member.';
 end if;
 if p_action='issue' then
   if p_email is distinct from email_now then
     raise exception using errcode='23P01', message='The email changed. Open the invitation again to review it.';
   end if;
   if p_hash is null or p_hash !~ '^[a-f0-9]{64}$' then
     raise exception using errcode='22023', message='Invalid invitation request.';
   end if;
   select * into inv from public.erp_event_staffing_invites where assignment_id=a.id for update;
   if found and inv.issued_at > issued - interval '60 seconds' then
     raise exception using errcode='23P01', message='An invitation was just attempted. Wait one minute before resending.';
   end if;
   insert into public.erp_event_staffing_invites(assignment_id,token_hash,recipient_email,issued_at,expires_at,issued_by)
     values(a.id,p_hash,email_now,issued,expiry,p_actor)
     on conflict (assignment_id) do update set token_hash=excluded.token_hash, recipient_email=excluded.recipient_email,
       issued_at=excluded.issued_at, expires_at=excluded.expires_at, issued_by=excluded.issued_by,
       delivery='sending', responded_at=null, response=null;
 end if;
 return jsonb_build_object('email',email_now,'name',a.member_name,'event',ev.event_name,
   'venue',ev.venue_name,'governorate',ev.governorate,'day',a.duty_date,'start',a.starts_at,
   'end',a.ends_at,'station',a.station,'role',a.role,'expiry',expiry);
end $$;

create or replace function public.erp_event_staffing_invite_reply_v1(p_hash text, p_reply text)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set timezone = 'UTC' as $$
declare
 ev public.events%rowtype;
 a public.erp_event_staffing_assignments%rowtype;
 m public.event_team_members%rowtype;
 inv public.erp_event_staffing_invites%rowtype;
 event_key uuid;
 assignment_key uuid;
begin
 if p_hash is null or p_hash !~ '^[a-f0-9]{64}$' or (p_reply is not null and p_reply not in ('confirmed','declined')) then return null; end if;
 select s.event_id,s.id into event_key,assignment_key
   from public.erp_event_staffing_invites i join public.erp_event_staffing_assignments s on s.id=i.assignment_id
   where i.token_hash=p_hash;
 if not found then return null; end if;
 select * into ev from public.events where id=event_key for update;
 if not found or ev.is_archived is true or ev.status::text='cancelled' or ev.event_start_date is null then return null; end if;
 select * into a from public.erp_event_staffing_assignments where id=assignment_key and event_id=ev.id for update;
 if not found or a.duty_date not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date then return null; end if;
 select * into m from public.event_team_members where id=a.member_id for share;
 if not found or m.is_active is not true then return null; end if;
 select * into inv from public.erp_event_staffing_invites where assignment_id=a.id and token_hash=p_hash for update;
 if not found or inv.expires_at <= clock_timestamp()
   or inv.recipient_email is distinct from btrim(coalesce(m.email,'')) then return null; end if;
 if inv.response is not null then
   return jsonb_build_object('response',a.response);
 end if;
 -- A manual decision wins; opening the link never writes a response.
 if a.response <> 'pending' then return jsonb_build_object('response',a.response); end if;
 if p_reply is not null then
   update public.erp_event_staffing_assignments set response=p_reply,updated_at=now(),updated_by='event-invite-email' where id=a.id;
   update public.erp_event_staffing_invites set responded_at=now(),response=p_reply where assignment_id=a.id;
   return jsonb_build_object('response',p_reply);
 end if;
 return jsonb_build_object('response','pending','event',ev.event_name,'venue',ev.venue_name,
   'governorate',ev.governorate,'day',a.duty_date,'start',a.starts_at,'end',a.ends_at,'station',a.station,'role',a.role);
end $$;

revoke all on function public.erp_event_staffing_invite_manage_v1(uuid,date,uuid,text,text,text,text) from public, anon, authenticated;
revoke all on function public.erp_event_staffing_invite_reply_v1(text,text) from public, anon, authenticated;
grant execute on function public.erp_event_staffing_invite_manage_v1(uuid,date,uuid,text,text,text,text) to service_role;
grant execute on function public.erp_event_staffing_invite_reply_v1(text,text) to service_role;
notify pgrst, 'reload schema';
commit;
