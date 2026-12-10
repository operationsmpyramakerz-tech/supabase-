begin;

create table if not exists public.erp_event_staffing_shift_targets (
 event_id uuid not null references public.events(id) on delete cascade,
 duty_date date not null,
 role text not null check (role in ('instructor','usher','organizer')),
 station text not null check (length(station) <= 140 and (role <> 'instructor' or station <> '')),
 station_key text generated always as (lower(btrim(station))) stored,
 starts_at time not null,
 ends_at time not null check (ends_at > starts_at and ends_at < '24:00'::time),
 needed integer not null check (needed between 1 and 100),
 updated_by text not null,
 updated_at timestamptz not null default now(),
 primary key(event_id,duty_date,role,station_key,starts_at,ends_at)
);

alter table public.erp_event_staffing_assignments
 add column if not exists replaces_assignment_id uuid references public.erp_event_staffing_assignments(id) on delete set null;
create unique index if not exists erp_event_staffing_one_replacement
 on public.erp_event_staffing_assignments(replaces_assignment_id) where replaces_assignment_id is not null;

alter table public.erp_event_staffing_shift_targets enable row level security;
revoke all on public.erp_event_staffing_shift_targets from public, anon, authenticated, service_role;

create or replace function public.erp_event_staffing_shifts_read_v1(p_event uuid,p_date date)
returns jsonb language sql stable security definer
set search_path=pg_catalog,public as $$
 select jsonb_build_object(
  'targets',coalesce((select jsonb_agg(jsonb_build_object(
    'role',t.role,'station',t.station,'starts_at',t.starts_at,'ends_at',t.ends_at,'needed',t.needed
   ) order by t.starts_at,t.station_key,t.ends_at)
   from public.erp_event_staffing_shift_targets t where t.event_id=p_event and t.duty_date=p_date),'[]'::jsonb),
  'replacements',coalesce((select jsonb_agg(a.replaces_assignment_id order by a.id)
   from public.erp_event_staffing_assignments a where a.event_id=p_event and a.duty_date=p_date
     and a.replaces_assignment_id is not null),'[]'::jsonb));
$$;

create or replace function public.erp_event_staffing_shifts_write_v1(
 p_event uuid,p_date date,p_action text,p_payload jsonb,p_actor text
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public set timezone='UTC' as $$
declare
 ev public.events%rowtype;
 withdrawn public.erp_event_staffing_assignments%rowtype;
 role_name text;
 place_name text;
 start_at time;
 finish_at time;
 target_count int;
 next_member uuid;
begin
 if p_date is null or coalesce(length(p_actor),0) not between 1 and 120 then
   raise exception using errcode='22023',message='Invalid shift request.';
 end if;
 select * into ev from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002',message='Event was not found.'; end if;
 if ev.is_archived is true or ev.status::text='cancelled' then
   raise exception using errcode='23514',message='Staffing is read-only for archived or cancelled events.';
 end if;
 if ev.event_start_date is null or p_date not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date then
   raise exception using errcode='22023',message='Pick a date within the event.';
 end if;

 if p_action='shift-target' then
   role_name := p_payload->>'role';
   place_name := btrim(coalesce(p_payload->>'station',''));
   start_at := (p_payload->>'start')::time;
   finish_at := (p_payload->>'end')::time;
   target_count := (p_payload->>'needed')::int;
   if role_name is null or role_name not in ('instructor','usher','organizer')
     or length(place_name)>140 or (role_name='instructor' and place_name='')
     or start_at is null or finish_at is null or start_at>=finish_at or finish_at>='24:00'::time
     or target_count is null or target_count not between 0 and 100 then
     raise exception using errcode='22023',message='Enter a valid station, shift time and target from 0 to 100.';
   end if;
   if target_count=0 then
     delete from public.erp_event_staffing_shift_targets
       where event_id=p_event and duty_date=p_date and role=role_name and station_key=lower(place_name)
       and starts_at=start_at and ends_at=finish_at;
   else
     insert into public.erp_event_staffing_shift_targets(event_id,duty_date,role,station,starts_at,ends_at,needed,updated_by)
       values(p_event,p_date,role_name,place_name,start_at,finish_at,target_count,p_actor)
       on conflict (event_id,duty_date,role,station_key,starts_at,ends_at)
       do update set needed=excluded.needed,updated_by=excluded.updated_by,updated_at=now();
   end if;

 elsif p_action='shift-replace' then
   select * into withdrawn from public.erp_event_staffing_assignments
     where id=(p_payload->>'declinedId')::uuid and event_id=p_event and duty_date=p_date for update;
   if not found then raise exception using errcode='P0002',message='Assignment was not found for this event and day.'; end if;
   if withdrawn.response <> 'declined' then
     raise exception using errcode='23514',message='Only a declined assignment can be replaced.';
   end if;
   if exists (select 1 from public.erp_event_staffing_assignments where replaces_assignment_id=withdrawn.id) then
     raise exception using errcode='23P01',message='This assignment already has a replacement. Refresh staffing.';
   end if;
   if (withdrawn.duty_date + withdrawn.starts_at) at time zone 'Africa/Cairo' <= clock_timestamp() then
     raise exception using errcode='23514',message='This shift has already started.';
   end if;
   next_member := (p_payload->>'memberId')::uuid;
   if next_member is null or next_member=withdrawn.member_id then
     raise exception using errcode='22023',message='Select a different member for the replacement.';
   end if;
   -- Derive all shift details from the scoped declined row. The original
   -- writer still validates active member, role and overlapping work.
   perform public.erp_event_staffing_write_v1(p_event,p_date,'assign',
     jsonb_build_object('memberId',next_member,'role',withdrawn.role,'station',withdrawn.station,
       'start',withdrawn.starts_at,'end',withdrawn.ends_at),p_actor);
   update public.erp_event_staffing_assignments set replaces_assignment_id=withdrawn.id
     where event_id=p_event and duty_date=p_date and member_id=next_member
       and starts_at=withdrawn.starts_at and ends_at=withdrawn.ends_at and response='pending';
   if not found then raise exception using errcode='23P01',message='The replacement could not be linked.'; end if;
 else
   raise exception using errcode='22023',message='Invalid shift action.';
 end if;
 return jsonb_build_object('saved',true);
exception when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
 raise exception using errcode='22023',message='Invalid shift values.';
end
$$;

revoke all on function public.erp_event_staffing_shifts_read_v1(uuid,date) from public,anon,authenticated;
revoke all on function public.erp_event_staffing_shifts_write_v1(uuid,date,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.erp_event_staffing_shifts_read_v1(uuid,date) to service_role;
grant execute on function public.erp_event_staffing_shifts_write_v1(uuid,date,text,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
