begin;

create table if not exists public.erp_event_staffing_needs (
  event_id uuid not null references public.events(id) on delete cascade,
  duty_date date not null,
  role text not null check (role in ('instructor','usher','organizer')),
  needed integer not null check (needed between 0 and 100),
  updated_at timestamptz not null default now(),
  updated_by text not null,
  primary key (event_id, duty_date, role)
);

create table if not exists public.erp_event_staffing_assignments (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  duty_date date not null,
  member_id uuid not null references public.event_team_members(id) on delete restrict,
  role text not null check (role in ('instructor','usher','organizer')),
  member_name text not null,
  station text not null default '' check (length(station) <= 140),
  starts_at time not null,
  ends_at time not null check (ends_at > starts_at and ends_at < '24:00'::time),
  response text not null default 'pending' check (response in ('pending','confirmed','declined')),
  attendance text check (attendance is null or (attendance in ('present','late','absent','excused') and response = 'confirmed')),
  updated_at timestamptz not null default now(),
  updated_by text not null
);
create index if not exists erp_event_staffing_by_event_day on public.erp_event_staffing_assignments(event_id,duty_date);
create index if not exists erp_event_staffing_by_member_day on public.erp_event_staffing_assignments(member_id,duty_date) where response <> 'declined';

alter table public.erp_event_staffing_needs enable row level security;
alter table public.erp_event_staffing_assignments enable row level security;
revoke all on public.erp_event_staffing_needs, public.erp_event_staffing_assignments from public, anon, authenticated, service_role;
grant select on public.erp_event_staffing_needs, public.erp_event_staffing_assignments to service_role;

create or replace function public.erp_event_staffing_write_v1(
  p_event uuid, p_date date, p_action text, p_payload jsonb, p_actor text
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
set timezone = 'UTC'
as $$
declare
  ev public.events%rowtype;
  member public.event_team_members%rowtype;
  item public.erp_event_staffing_assignments%rowtype;
  role_name text;
  start_at time;
  end_at time;
  placement text;
  next_response text;
  next_attendance text;
  qty integer;
begin
  if coalesce(length(p_actor),0) not between 1 and 120 or p_date is null then
    raise exception using errcode='22023', message='Invalid staffing request.';
  end if;
  select * into ev from public.events where id=p_event for update;
  if not found then raise exception using errcode='P0002', message='Event was not found.'; end if;
  if ev.is_archived is true or ev.status::text = 'cancelled' then
    raise exception using errcode='23514', message='Staffing is read-only for archived or cancelled events.';
  end if;
  if ev.event_start_date is null or p_date < ev.event_start_date::date or p_date > coalesce(ev.event_end_date,ev.event_start_date)::date then
    raise exception using errcode='22023', message='Pick a date within the event.';
  end if;

  if p_action = 'need' then
    role_name := p_payload->>'role';
    qty := (p_payload->>'needed')::integer;
    if role_name is null or role_name not in ('instructor','usher','organizer') or qty is null or qty not between 0 and 100 then
      raise exception using errcode='22023', message='Enter a required count from 0 to 100.';
    end if;
    insert into public.erp_event_staffing_needs(event_id,duty_date,role,needed,updated_by)
      values(p_event,p_date,role_name,qty,p_actor)
      on conflict (event_id,duty_date,role) do update set needed=excluded.needed,updated_by=excluded.updated_by,updated_at=now();
  elsif p_action = 'assign' then
    select * into member from public.event_team_members where id=(p_payload->>'memberId')::uuid for update;
    if not found or member.is_active is false then
      raise exception using errcode='22023', message='Select an active team member.';
    end if;
    role_name := p_payload->>'role';
    if role_name is null or role_name not in ('instructor','usher','organizer') or member.role::text is distinct from role_name then
      raise exception using errcode='22023', message='The member does not match the selected role.';
    end if;
    placement := trim(coalesce(p_payload->>'station',''));
    if length(placement) > 140 or (role_name = 'instructor' and placement = '') then
      raise exception using errcode='22023', message='Enter the instructor’s station.';
    end if;
    start_at := (p_payload->>'start')::time;
    end_at := (p_payload->>'end')::time;
    if start_at is null or end_at is null or end_at <= start_at or end_at >= '24:00'::time then
      raise exception using errcode='22023', message='End time must be after start time on the same day.';
    end if;
    if exists (
      select 1 from public.erp_event_staffing_assignments a join public.events other on other.id=a.event_id
      where a.member_id=member.id and a.duty_date=p_date and a.response <> 'declined'
        and other.is_archived is not true and other.status::text <> 'cancelled'
        and a.starts_at < end_at and a.ends_at > start_at
    ) then raise exception using errcode='23P01', message='This member already has an overlapping assignment.'; end if;
    insert into public.erp_event_staffing_assignments(event_id,duty_date,member_id,role,member_name,station,starts_at,ends_at,updated_by)
      values(p_event,p_date,member.id,role_name,coalesce(member.name,'Team member'),placement,start_at,end_at,p_actor);
  elsif p_action in ('response','attendance') then
    select * into item from public.erp_event_staffing_assignments
      where id=(p_payload->>'assignmentId')::uuid and event_id=p_event and duty_date=p_date for update;
    if not found then raise exception using errcode='P0002', message='Assignment was not found for this event and day.'; end if;
    if item.response is distinct from p_payload->>'expectedResponse' then
      raise exception using errcode='23P01', message='The assignment changed. Refresh and try again.';
    end if;
    if p_action = 'response' then
      next_response := p_payload->>'value';
      if next_response is null or next_response not in ('confirmed','declined') or item.response = 'declined'
        or item.attendance is not null or (item.response = 'confirmed' and next_response = 'confirmed') then
        raise exception using errcode='23514', message='This response cannot be changed.';
      end if;
      update public.erp_event_staffing_assignments set response=next_response,updated_by=p_actor,updated_at=now() where id=item.id;
    else
      next_attendance := p_payload->>'value';
      if next_attendance is null or next_attendance not in ('present','late','absent','excused') or item.response <> 'confirmed'
        or p_date > (now() at time zone 'Africa/Cairo')::date then
        raise exception using errcode='23514', message='Attendance is available only for confirmed members on or after the event day.';
      end if;
      if item.attendance is distinct from (p_payload->>'expectedAttendance') then
        raise exception using errcode='23P01', message='Attendance changed. Refresh and try again.';
      end if;
      update public.erp_event_staffing_assignments set attendance=next_attendance,updated_by=p_actor,updated_at=now() where id=item.id;
    end if;
  else
    raise exception using errcode='22023', message='Invalid staffing action.';
  end if;
  return jsonb_build_object('saved', true);
exception
  when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
    raise exception using errcode='22023', message='Invalid staffing values.';
end
$$;

revoke all on function public.erp_event_staffing_write_v1(uuid,date,text,jsonb,text) from public, anon, authenticated;
grant execute on function public.erp_event_staffing_write_v1(uuid,date,text,jsonb,text) to service_role;
notify pgrst, 'reload schema';
commit;
