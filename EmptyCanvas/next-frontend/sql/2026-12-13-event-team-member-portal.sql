begin;
-- Prerequisites: Event Team public registration and Staffing Shift Coverage.
create table if not exists public.erp_event_team_open_days (
  event_id uuid not null references public.events(id) on delete cascade,
  duty_date date not null,
  primary key (event_id,duty_date)
);
create table if not exists public.erp_event_team_join_requests (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  duty_date date not null,
  member_id uuid not null references public.event_team_members(id) on delete cascade,
  role text not null check (role in ('instructor','usher','organizer')),
  station text not null,
  station_key text generated always as (lower(btrim(station))) stored,
  starts_at time not null,
  ends_at time not null,
  requested_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  reviewed_at timestamptz,
  reviewed_by text,
  assignment_id uuid references public.erp_event_staffing_assignments(id) on delete set null,
  unique(event_id,duty_date,member_id,role,station_key,starts_at,ends_at)
);
create index if not exists erp_event_team_requests_member on public.erp_event_team_join_requests(member_id, requested_at desc);
create index if not exists erp_event_team_requests_day on public.erp_event_team_join_requests(event_id,duty_date,status);

alter table public.event_team_public_accounts add column if not exists session_version int not null default 0;
alter table public.event_team_public_accounts add column if not exists recovery_email text;
-- Backfill only when an address uniquely identifies an existing account.
with candidates as (
 select a.id,lower(btrim(m.email)) as address,count(*) over(partition by lower(btrim(m.email))) as matches
 from public.event_team_public_accounts a join public.event_team_members m on m.id=a.member_id
 where btrim(m.email) ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' and length(btrim(m.email)) <= 220
)
update public.event_team_public_accounts a set recovery_email=c.address from candidates c
 where c.id=a.id and c.matches=1 and a.recovery_email is null
 and not exists(select 1 from public.event_team_public_accounts b where b.recovery_email=c.address);
create unique index if not exists erp_event_team_recovery_email on public.event_team_public_accounts(recovery_email) where recovery_email is not null;

create table if not exists public.erp_event_team_account_links (
  account_id uuid not null references public.event_team_public_accounts(id) on delete cascade,
  kind text not null check (kind in ('reset','email')),
  digest text not null unique,
  destination text not null,
  session_version int not null,
  issued_at timestamptz not null,
  used_at timestamptz,
  primary key(account_id,kind)
);
alter table public.erp_event_team_open_days enable row level security;
alter table public.erp_event_team_join_requests enable row level security;
alter table public.erp_event_team_account_links enable row level security;
revoke all on public.erp_event_team_open_days,public.erp_event_team_join_requests,public.erp_event_team_account_links from public,anon,authenticated,service_role;

create or replace view public.erp_event_team_open_slots_v1 as
select t.*,e.event_name,e.venue_name,e.governorate,t.needed - (
 select count(distinct a.member_id)::int from public.erp_event_staffing_assignments a
 where a.event_id=t.event_id and a.duty_date=t.duty_date and a.role=t.role and lower(btrim(a.station))=t.station_key
 and a.starts_at=t.starts_at and a.ends_at=t.ends_at and a.response in ('confirmed','pending')
) as remaining
from public.erp_event_staffing_shift_targets t
join public.erp_event_team_open_days d using(event_id,duty_date)
join public.events e on e.id=t.event_id
where e.is_archived is not true and e.status::text in ('submitted','in_progress') and
 t.duty_date between e.event_start_date::date and coalesce(e.event_end_date,e.event_start_date)::date
 and (t.duty_date+t.starts_at) at time zone 'Africa/Cairo' > now();
revoke all on public.erp_event_team_open_slots_v1 from public,anon,authenticated,service_role;

create or replace function public.erp_event_team_portal_read_v1(p_member uuid,p_from date)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
  'slots',coalesce((select jsonb_agg(to_jsonb(s) order by s.day,s.start,s.event_id,s.role,s.station) from (
    select o.event_id,o.event_name,o.venue_name,o.governorate,o.duty_date as day,o.role,o.station,o.starts_at as start,o.ends_at as "end",o.remaining
    from public.erp_event_team_open_slots_v1 o
    where o.remaining>0 and o.duty_date>=p_from and o.duty_date<p_from+interval '1 month'
    order by o.duty_date,o.starts_at,o.event_id,o.role,o.station limit 500
   )s),'[]'::jsonb),
  'applications',coalesce((select jsonb_agg(to_jsonb(r) order by r.requested_at desc) from (
    select j.id,j.event_id,e.event_name,j.duty_date as day,j.role,j.station,j.starts_at as start,j.ends_at as "end",
     case when e.is_archived is true or e.status::text='cancelled' then 'cancelled'
          when j.status='accepted' and a.response is distinct from 'confirmed' then 'cancelled'
          when j.status='pending' and (j.duty_date+j.starts_at) at time zone 'Africa/Cairo' <= now() then 'closed'
          else j.status end as status,j.requested_at
    from public.erp_event_team_join_requests j join public.events e on e.id=j.event_id
    left join public.erp_event_staffing_assignments a on a.id=j.assignment_id
    where j.member_id=p_member order by j.requested_at desc limit 100
   )r),'[]'::jsonb));
$$;

create or replace function public.erp_event_team_portal_admin_read_v1(p_event uuid,p_day date)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
 'published', exists(select 1 from public.erp_event_team_open_days where event_id=p_event and duty_date=p_day),
 'requests',coalesce((select jsonb_agg(to_jsonb(x) order by x.requested_at desc) from (
 select j.id,j.role,j.station,j.starts_at as start,j.ends_at as "end",j.status,j.requested_at,m.name,m.role as member_role
 from public.erp_event_team_join_requests j join public.event_team_members m on m.id=j.member_id
 where j.event_id=p_event and j.duty_date=p_day order by (j.status='pending') desc,j.requested_at desc limit 250
 )x),'[]'::jsonb));
$$;

create or replace function public.erp_event_team_portal_write_v1(p_event uuid,p_day date,p_action text,p_body jsonb,p_member uuid,p_actor text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public set timezone='UTC' as $$
declare
 ev public.events%rowtype;
 req public.erp_event_team_join_requests%rowtype;
 m public.event_team_members%rowtype;
 slot record;
 new_assignment uuid;
begin
 select * into ev from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
 if ev.is_archived is true or ev.status::text not in ('submitted','in_progress') or
    p_day is null or ev.event_start_date is null or p_day not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date then
   raise exception using errcode='23514',message='This event day is closed.';
 end if;
 if p_action='apply' then
   select * into m from public.event_team_members where id=p_member for update;
   if not found or m.is_active is false then
     raise exception using errcode='23514',message='This membership is inactive.';
   end if;
   select * into slot from public.erp_event_team_open_slots_v1 where event_id=p_event and duty_date=p_day
    and role=p_body->>'role' and station_key=lower(btrim(coalesce(p_body->>'station','')))
    and starts_at=(p_body->>'start')::time and ends_at=(p_body->>'end')::time and remaining>0;
   if not found then raise exception using errcode='23514',message='This shift is no longer open.'; end if;
   if exists(select 1 from public.erp_event_staffing_assignments a join public.events e on e.id=a.event_id
    where a.member_id=p_member and a.duty_date=p_day and a.response<>'declined'
    and e.is_archived is not true and e.status::text<>'cancelled' and a.starts_at<slot.ends_at and a.ends_at>slot.starts_at) then
     raise exception using errcode='23P01',message='You already have a staffing assignment at this time.';
   end if;
   insert into public.erp_event_team_join_requests(event_id,duty_date,member_id,role,station,starts_at,ends_at)
    values(p_event,p_day,p_member,slot.role,slot.station,slot.starts_at,slot.ends_at) on conflict do nothing;
   return jsonb_build_object('saved',true);
 end if;
 if p_member is not null or coalesce(length(p_actor),0) not between 1 and 120 then
  raise exception using errcode='22023',message='Staffing review is required.';
 end if;
 if p_action='publish' then
   if not exists(select 1 from public.erp_event_staffing_shift_targets t where event_id=p_event and duty_date=p_day
     and (duty_date+starts_at) at time zone 'Africa/Cairo' > now()) then
     raise exception using errcode='23514',message='Add a future shift target for this day first.';
   end if;
   insert into public.erp_event_team_open_days values(p_event,p_day) on conflict do nothing;
 elsif p_action='unpublish' then
   delete from public.erp_event_team_open_days where event_id=p_event and duty_date=p_day;
 elsif p_action in ('accept','decline') then
   select * into req from public.erp_event_team_join_requests where id=(p_body->>'requestId')::uuid
      and event_id=p_event and duty_date=p_day for update;
   if not found or req.status<>'pending' then raise exception using errcode='23514',message='This request is no longer pending.'; end if;
   if p_action='accept' then
     -- Same event/member lock order as the existing staffing writer.
     select * into m from public.event_team_members where id=req.member_id for update;
     if not found or m.is_active is false then raise exception using errcode='23514',message='This membership is inactive.'; end if;
     -- Stop taking new requests when unpublished; existing requests can still be reviewed.
     if (p_day+req.starts_at) at time zone 'Africa/Cairo' <= now() or not exists(
       select 1 from public.erp_event_staffing_shift_targets t where t.event_id=p_event and t.duty_date=p_day and t.role=req.role
       and t.station_key=req.station_key and t.starts_at=req.starts_at and t.ends_at=req.ends_at and t.needed > (
         select count(distinct a.member_id) from public.erp_event_staffing_assignments a where a.event_id=p_event and a.duty_date=p_day
         and a.role=req.role and lower(btrim(a.station))=req.station_key and a.starts_at=req.starts_at and a.ends_at=req.ends_at and a.response in ('confirmed','pending')
       )
     ) then raise exception using errcode='23514',message='The shift has started, was removed or is full.'; end if;
     if exists(select 1 from public.erp_event_staffing_assignments a join public.events e on e.id=a.event_id
       where a.member_id=req.member_id and a.duty_date=p_day and a.response<>'declined'
       and e.is_archived is not true and e.status::text<>'cancelled' and a.starts_at<req.ends_at and a.ends_at>req.starts_at) then
       raise exception using errcode='23P01',message='This member already has an overlapping assignment.';
     end if;
     -- Reviewer is explicitly approving the role requested for this shift. Do not change the member's directory role.
     insert into public.erp_event_staffing_assignments(event_id,duty_date,member_id,role,member_name,station,starts_at,ends_at,response,updated_by)
     values(p_event,p_day,m.id,req.role,coalesce(m.name,'Team member'),req.station,req.starts_at,req.ends_at,'confirmed',p_actor)
     returning id into new_assignment;
   end if;
   update public.erp_event_team_join_requests set status=case when p_action='accept' then 'accepted' else 'declined' end,
      reviewed_by=p_actor,reviewed_at=now(),assignment_id=new_assignment where id=req.id;
 else
   raise exception using errcode='22023',message='Invalid team portal action.';
 end if;
 return jsonb_build_object('saved',true);
end
$$;

create or replace function public.erp_event_team_issue_link_v1(p_account uuid,p_kind text,p_destination text,p_digest text,p_version int)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare a public.event_team_public_accounts%rowtype;
begin
 if p_kind not in ('reset','email') or p_digest !~ '^[0-9a-f]{64}$' or p_destination !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
   or length(p_destination)>220 then return false; end if;
 -- Serialize issuance across accounts to enforce the destination throttle.
 perform pg_advisory_xact_lock(20261213, 973);
 select * into a from public.event_team_public_accounts where id=p_account for update;
 if not found or a.session_version is distinct from p_version or not exists(
   select 1 from public.event_team_members m where m.id=a.member_id and m.is_active is not false
 ) then return false; end if;
 if p_kind='reset' and a.recovery_email is distinct from p_destination then return false; end if;
 if p_kind='email' and exists(select 1 from public.event_team_public_accounts b where b.id<>p_account and b.recovery_email=p_destination) then return false; end if;
 if exists(select 1 from public.erp_event_team_account_links where issued_at>now()-interval '60 seconds'
   and ((account_id=p_account and kind=p_kind) or destination=p_destination)) then return false; end if;
 if (select count(*) from public.erp_event_team_account_links where issued_at>now()-interval '1 hour') >= 120 then return false; end if;
 insert into public.erp_event_team_account_links values(p_account,p_kind,p_digest,p_destination,p_version,now(),null)
 on conflict(account_id,kind) do update set digest=excluded.digest,destination=excluded.destination,
  session_version=excluded.session_version,issued_at=excluded.issued_at,used_at=null;
 return true;
end
$$;

create or replace function public.erp_event_team_use_link_v1(p_kind text,p_digest text,p_password_hash text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare l public.erp_event_team_account_links%rowtype; a public.event_team_public_accounts%rowtype;
begin
 select * into l from public.erp_event_team_account_links where digest=p_digest and kind=p_kind;
 if not found then return false; end if;
 select * into a from public.event_team_public_accounts where id=l.account_id for update;
 if not found then return false; end if;
 select * into l from public.erp_event_team_account_links where digest=p_digest and kind=p_kind for update;
 if not found or l.used_at is not null or l.issued_at <= now()-interval '30 minutes'
   or l.session_version is distinct from a.session_version or not exists(
    select 1 from public.event_team_members m where m.id=a.member_id and m.is_active is not false
   ) then return false; end if;
 if p_kind='reset' and a.recovery_email=l.destination and p_password_hash ~ '^scrypt[$][A-Za-z0-9_-]{22}[$][A-Za-z0-9_-]{86}$' then
   update public.event_team_public_accounts set password_hash=p_password_hash,session_version=session_version+1 where id=a.id;
 elsif p_kind='email' then
   update public.event_team_public_accounts set recovery_email=l.destination,session_version=session_version+1 where id=a.id;
   update public.event_team_members set email=l.destination where id=a.member_id;
 else return false;
 end if;
 update public.erp_event_team_account_links set used_at=now() where account_id=a.id and used_at is null;
 return true;
exception when unique_violation then return false;
end
$$;

create or replace function public.erp_event_team_link_valid_v1(p_kind text,p_digest text)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
 select exists(select 1 from public.erp_event_team_account_links l
  join public.event_team_public_accounts a on a.id=l.account_id
  join public.event_team_members m on m.id=a.member_id
  where l.kind=p_kind and l.digest=p_digest and l.used_at is null and l.issued_at>now()-interval '30 minutes'
   and m.is_active is not false and a.session_version=l.session_version
   and (p_kind='email' or a.recovery_email=l.destination));
$$;

revoke all on function public.erp_event_team_link_valid_v1(text,text),public.erp_event_team_portal_read_v1(uuid,date),public.erp_event_team_portal_admin_read_v1(uuid,date),
 public.erp_event_team_portal_write_v1(uuid,date,text,jsonb,uuid,text),public.erp_event_team_issue_link_v1(uuid,text,text,text,int),
 public.erp_event_team_use_link_v1(text,text,text) from public,anon,authenticated;
grant execute on function public.erp_event_team_link_valid_v1(text,text),public.erp_event_team_portal_read_v1(uuid,date),public.erp_event_team_portal_admin_read_v1(uuid,date),
 public.erp_event_team_portal_write_v1(uuid,date,text,jsonb,uuid,text),public.erp_event_team_issue_link_v1(uuid,text,text,text,int),
 public.erp_event_team_use_link_v1(text,text,text) to service_role;
notify pgrst,'reload schema';
commit;
