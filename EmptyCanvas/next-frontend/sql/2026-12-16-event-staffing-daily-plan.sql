begin;

create table if not exists public.erp_event_staffing_daily_roles (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  label text not null check (char_length(label) between 2 and 48),
  created_at timestamptz not null default now(),
  created_by text not null
);
create unique index if not exists erp_event_staffing_daily_role_name
  on public.erp_event_staffing_daily_roles(event_id, lower(label));
alter table public.erp_event_staffing_daily_roles enable row level security;
revoke all on public.erp_event_staffing_daily_roles from public, anon, authenticated, service_role;
grant select on public.erp_event_staffing_daily_roles to service_role;

-- Only the daily plan accepts new roles; legacy station/shift/portal rules are untouched.
alter table public.erp_event_staffing_needs
  drop constraint if exists erp_event_staffing_needs_role_check;
alter table public.erp_event_staffing_needs
  add constraint erp_event_staffing_needs_role_check check (
    role in ('instructor','usher','organizer') or
    role ~ '^daily:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

create or replace function public.erp_event_staffing_daily_plan_v1(
  p_event uuid, p_day date, p_role text, p_label text, p_needed integer,
  p_expected integer, p_actor text
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
set timezone = 'UTC'
as $$
declare
  ev public.events%rowtype;
  role_key text := p_role;
  clean_label text;
  role_id uuid;
  current_count integer;
begin
  if p_day is null or p_needed is null or p_needed not between 0 and 100
    or coalesce(char_length(trim(p_actor)),0) not between 1 and 120 then
    raise exception using errcode='22023',message='Enter a required count from 0 to 100.';
  end if;

  select * into ev from public.events where id=p_event for update;
  if not found then raise exception using errcode='P0002',message='Event was not found.'; end if;
  if ev.is_archived is true or ev.status::text = 'cancelled' then
    raise exception using errcode='23514',message='Staffing is read-only for archived or cancelled events.';
  end if;
  if ev.event_start_date is null or p_day < ev.event_start_date::date or
     p_day > coalesce(ev.event_end_date,ev.event_start_date)::date then
    raise exception using errcode='22023',message='Pick a date within the event.';
  end if;

  if p_label is not null and p_role is null then
    clean_label := trim(regexp_replace(p_label, '[[:space:]]+', ' ', 'g'));
    if char_length(clean_label) not between 2 and 48 or clean_label ~ '[[:cntrl:]]'
      or lower(clean_label) in ('instructor','instructors','usher','ushers','asher','ashers','organizer','organizers','organiser','organisers')
      or p_needed = 0 or p_expected is not null then
      raise exception using errcode='22023',message='Enter a new role name and a required count above 0.';
    end if;
    if exists(select 1 from public.erp_event_staffing_daily_roles r
       where r.event_id=p_event and lower(r.label)=lower(clean_label)) then
      raise exception using errcode='23514',message='This role already exists. Refresh and select it from the role list.';
    end if;
    if (select count(*) from public.erp_event_staffing_daily_roles r where r.event_id=p_event) >= 50 then
      raise exception using errcode='23514',message='This event already has 50 custom roles.';
    end if;
    insert into public.erp_event_staffing_daily_roles(event_id,label,created_by)
      values(p_event,clean_label,p_actor) returning id into role_id;
    role_key := 'daily:' || role_id::text;
  elsif p_label is not null or role_key is null or (
    role_key not in ('instructor','usher','organizer') and
    not exists(select 1 from public.erp_event_staffing_daily_roles r
      where r.event_id=p_event and 'daily:' || r.id::text = role_key)
  ) then
    raise exception using errcode='22023',message='Select a role from this event.';
  end if;

  select needed into current_count from public.erp_event_staffing_needs
    where event_id=p_event and duty_date=p_day and role=role_key;
  if current_count is distinct from p_expected then
    raise exception using errcode='23514',message='The day plan changed. Refresh and check the current count.';
  end if;
  if p_needed = 0 then
    delete from public.erp_event_staffing_needs
      where event_id=p_event and duty_date=p_day and role=role_key;
  else
    insert into public.erp_event_staffing_needs(event_id,duty_date,role,needed,updated_by)
    values(p_event,p_day,role_key,p_needed,p_actor)
    on conflict(event_id,duty_date,role) do update
      set needed=excluded.needed,updated_by=excluded.updated_by,updated_at=now();
  end if;
  return jsonb_build_object('saved',true,'role',role_key);
end;
$$;

revoke all on function public.erp_event_staffing_daily_plan_v1(uuid,date,text,text,integer,integer,text)
  from public, anon, authenticated, service_role;
grant execute on function public.erp_event_staffing_daily_plan_v1(uuid,date,text,text,integer,integer,text) to service_role;

notify pgrst, 'reload schema';
commit;
