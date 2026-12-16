begin;
create table if not exists public.erp_event_day_invites (
  event_id uuid not null references public.events(id) on delete cascade,
  duty_date date not null,
  member_id uuid not null,
  recipient_name text not null,
  email text not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  delivery text not null default 'sending' check (delivery in ('sending','sent','unconfirmed','not_sent')),
  reply text not null default 'pending' check (reply in ('pending','accepted','declined')),
  sent_by text not null,
  issued_at timestamptz not null default now(),
  replied_at timestamptz,
  primary key(event_id,duty_date,member_id),
  unique(event_id,duty_date,email)
);
alter table public.erp_event_day_invites enable row level security;
revoke all on public.erp_event_day_invites from public,anon,authenticated,service_role;
grant select (event_id,duty_date,member_id,recipient_name,email,delivery,reply,issued_at,replied_at)
  on public.erp_event_day_invites to service_role;

create or replace function public.erp_event_day_invite_issue_v1(
  p_event uuid,p_day date,p_member uuid,p_email text,p_hash text,p_actor text
) returns boolean language plpgsql security definer set search_path=pg_catalog,public set timezone='UTC' as $$
declare ev public.events%rowtype; m public.event_team_members%rowtype; mail text; changed uuid;
begin
  if p_day is null or p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
    or coalesce(length(trim(p_actor)),0) not between 1 and 120 then
    raise exception using errcode='22023',message='Invalid invitation request.';
  end if;
  select * into ev from public.events where id=p_event for update;
  if not found or ev.is_archived is true or ev.status::text='cancelled'
    or ev.event_start_date is null or p_day not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date
    or p_day < (now() at time zone 'Africa/Cairo')::date then
    raise exception using errcode='23514',message='This event day is not open for invitations.';
  end if;
  select * into m from public.event_team_members where id=p_member;
  mail:=lower(trim(m.email));
  if m.is_active is distinct from true or mail is null or mail is distinct from lower(trim(p_email))
    or length(mail)>220 or mail !~ '^[^[:space:]@<>,;"]+@[^[:space:]@<>,;"]+\.[^[:space:]@<>,;"]+$' then
    raise exception using errcode='23514',message='The member email or availability changed. Refresh the list.';
  end if;
  begin
    insert into public.erp_event_day_invites(event_id,duty_date,member_id,recipient_name,email,token_hash,sent_by)
      values(p_event,p_day,p_member,coalesce(nullif(trim(m.name),''),'Team member'),mail,p_hash,p_actor)
    on conflict(event_id,duty_date,member_id) do update set
      recipient_name=excluded.recipient_name,email=excluded.email,token_hash=excluded.token_hash,
      delivery='sending',sent_by=excluded.sent_by,issued_at=now()
    where erp_event_day_invites.delivery='not_sent' and erp_event_day_invites.reply='pending'
    returning member_id into changed;
  exception when unique_violation then
    -- Do not deliver twice to a shared inbox or reuse a token.
    return false;
  end;
  return changed is not null;
end;
$$;

create or replace function public.erp_event_day_invite_mark_v1(p_hash text,p_status text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if p_status is null or p_status not in ('sent','not_sent','unconfirmed') then
    raise exception using errcode='22023',message='Invalid delivery status.';
  end if;
  update public.erp_event_day_invites i set delivery=p_status
  where i.token_hash=p_hash and i.delivery='sending' and (p_status<>'not_sent' or i.reply='pending');
  return found;
end;
$$;

create or replace function public.erp_event_day_invite_reply_v1(p_hash text,p_reply text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public set timezone='UTC' as $$
declare i public.erp_event_day_invites%rowtype; ev public.events%rowtype;
begin
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
    or (p_reply is not null and p_reply not in ('accepted','declined')) then return null; end if;
  select * into i from public.erp_event_day_invites where token_hash=p_hash;
  if not found or i.delivery='not_sent' then return null; end if;
  -- Same lock order as issuance; availability has no effect on assignments.
  select * into ev from public.events where id=i.event_id for share;
  if not found or ev.is_archived is true or ev.status::text='cancelled'
    or ev.event_start_date is null or i.duty_date not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date
    or i.duty_date < (now() at time zone 'Africa/Cairo')::date
    or not exists (select 1 from public.event_team_members m where m.id=i.member_id and m.is_active is true
      and lower(trim(m.email))=i.email) then return null; end if;
  if p_reply is not null then
    update public.erp_event_day_invites set reply=p_reply,replied_at=now()
      where token_hash=p_hash and delivery<>'not_sent' and reply is distinct from p_reply returning * into i;
    if not found then select * into i from public.erp_event_day_invites where token_hash=p_hash and delivery<>'not_sent'; end if;
    if not found then return null; end if;
  end if;
  return jsonb_build_object('eventId',i.event_id,'day',i.duty_date,'reply',i.reply);
end;
$$;

revoke all on function public.erp_event_day_invite_issue_v1(uuid,date,uuid,text,text,text),
  public.erp_event_day_invite_mark_v1(text,text),public.erp_event_day_invite_reply_v1(text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.erp_event_day_invite_issue_v1(uuid,date,uuid,text,text,text),
  public.erp_event_day_invite_mark_v1(text,text),public.erp_event_day_invite_reply_v1(text,text) to service_role;
notify pgrst,'reload schema';
commit;
