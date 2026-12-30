begin;

-- Independent day-level station allocation. No changes to existing invitation,
-- attendance, payout, or shift records; no employee may be assigned twice per day.
create table if not exists public.erp_event_station_members (
  event_id uuid not null references public.events(id) on delete cascade,
  duty_date date not null,
  member_id uuid not null,
  component_id uuid not null,
  member_name text not null,
  role_key text,
  role_label text,
  assigned_at timestamptz not null default now(),
  assigned_by text not null,
  primary key(event_id,duty_date,member_id)
);
create index if not exists erp_event_station_members_component_idx on public.erp_event_station_members(event_id,duty_date,component_id);
alter table public.erp_event_station_members enable row level security;
revoke all on public.erp_event_station_members from public,anon,authenticated,service_role;

create or replace function public.erp_event_station_members_read_v1(p_event uuid,p_day date)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
  'candidates',coalesce((select jsonb_agg(jsonb_build_object(
    'memberId',i.member_id,'name',i.recipient_name,'roleKey',i.role_key,'roleLabel',i.role_label
   ) order by i.recipient_name,i.member_id)
   from public.erp_event_day_invites i join public.event_team_members m on m.id=i.member_id and m.is_active is true
   where i.event_id=p_event and i.duty_date=p_day and i.reply='accepted'),'[]'::jsonb),
  'assignments',coalesce((select jsonb_agg(jsonb_build_object(
    'memberId',a.member_id,'componentId',a.component_id,'name',a.member_name,'roleKey',a.role_key,'roleLabel',a.role_label
   ) order by a.member_name,a.member_id)
   from public.erp_event_station_members a where a.event_id=p_event and a.duty_date=p_day),'[]'::jsonb)
 );
$$;

create or replace function public.erp_event_station_members_write_v1(
 p_event uuid,p_day date,p_component uuid,p_members uuid[],p_expected uuid[],p_actor text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public set timezone='UTC' as $$
declare ev public.events%rowtype; current_members uuid[]; expected_members uuid[]; member uuid;
begin
 if p_day is null or p_component is null or p_members is null or p_expected is null
  or cardinality(p_members)>500 or cardinality(p_expected)>500 or coalesce(length(trim(p_actor)),0) not between 1 and 120
  or array_position(p_members,null) is not null or array_position(p_expected,null) is not null
  or cardinality(p_members)<>(select count(distinct x) from unnest(p_members) x)
  or cardinality(p_expected)<>(select count(distinct x) from unnest(p_expected) x)
 then raise exception using errcode='22023',message='Invalid station member selection.'; end if;
 select * into ev from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
 if ev.is_archived is true or ev.status::text not in ('submitted','in_progress') then
  raise exception using errcode='23514',message='This event is read-only.';
 end if;
 if ev.event_start_date is null or p_day not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date then
  raise exception using errcode='22023',message='Pick a date within the event.';
 end if;
 if not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(to_jsonb(ev.projects))='array' then to_jsonb(ev.projects) else '[]'::jsonb end) p
   where coalesce(p->>'componentId',p->>'component_id')=p_component::text) then
  raise exception using errcode='22023',message='Choose a station from this event.';
 end if;
 select coalesce(array_agg(a.member_id order by a.member_id),'{}'::uuid[]) into current_members
 from public.erp_event_station_members a where a.event_id=p_event and a.duty_date=p_day and a.component_id=p_component;
 select coalesce(array_agg(x order by x),'{}'::uuid[]) into expected_members from unnest(p_expected) x;
 if current_members is distinct from expected_members then
  raise exception using errcode='23P01',message='Station members changed. Reload before saving.';
 end if;
 -- Validate the entire change before any removal. New selections must still be accepted
 -- and active. Existing allocations may be retained or removed even if the member becomes inactive.
 foreach member in array p_members loop
  if member=any(current_members) then continue; end if;
  if exists(select 1 from public.erp_event_station_members a where a.event_id=p_event and a.duty_date=p_day and a.member_id=member) then
   raise exception using errcode='23514',message='A selected person is already assigned to another station. Remove that assignment first.';
  end if;
  perform 1 from public.erp_event_day_invites i join public.event_team_members m on m.id=i.member_id
   where i.event_id=p_event and i.duty_date=p_day and i.member_id=member and i.reply='accepted' and m.is_active is true
   for share of i,m;
  if not found then raise exception using errcode='23514',message='Only active people who accepted this event day can be assigned.'; end if;
 end loop;
 delete from public.erp_event_station_members a where a.event_id=p_event and a.duty_date=p_day and a.component_id=p_component
  and not(a.member_id=any(p_members));
 insert into public.erp_event_station_members(event_id,duty_date,component_id,member_id,member_name,role_key,role_label,assigned_by)
 select p_event,p_day,p_component,i.member_id,i.recipient_name,i.role_key,i.role_label,p_actor
 from public.erp_event_day_invites i where i.event_id=p_event and i.duty_date=p_day
 and i.member_id=any(p_members) and not(i.member_id=any(current_members));
 return public.erp_event_station_members_read_v1(p_event,p_day);
end;
$$;

-- Preserve legacy assignment/target rows and their original dates and times.
-- A slot edited or deleted under the new design is no longer their owner.
-- The original RPC still checks permissions/state, revision, overlap and limits.
create or replace function public.erp_event_agenda_write_v2(p_event uuid,p_day date,p_action text,p_body jsonb,p_actor text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public set timezone='UTC' as $$
declare slot_id uuid; ver uuid;
begin
 if jsonb_typeof(p_body) is distinct from 'object' or p_body ? 'stations' then
  raise exception using errcode='22023',message='Agenda accepts only a title and time range.';
 end if;
 perform 1 from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
 slot_id:=(p_body->>'id')::uuid; ver:=(p_body->>'revision')::uuid;
 if slot_id is not null then
  perform 1 from public.erp_event_agenda_slots s where s.id=slot_id and s.event_id=p_event and s.duty_date=p_day and s.revision=ver;
  if not found then raise exception using errcode='23P01',message='Time slot changed. Reload before saving.'; end if;
  update public.erp_event_staffing_shift_targets t set agenda_slot_id=null
   where t.agenda_slot_id=slot_id and t.event_id=p_event and t.duty_date=p_day;
 end if;
 return public.erp_event_agenda_write_v1(p_event,p_day,p_action,p_body||'{"stations":[]}'::jsonb,p_actor);
exception when invalid_text_representation then
 raise exception using errcode='22023',message='Invalid agenda values.';
end;
$$;
revoke all on function public.erp_event_station_members_read_v1(uuid,date),
 public.erp_event_station_members_write_v1(uuid,date,uuid,uuid[],uuid[],text),
 public.erp_event_agenda_write_v2(uuid,date,text,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.erp_event_station_members_read_v1(uuid,date),
 public.erp_event_station_members_write_v1(uuid,date,uuid,uuid[],uuid[],text),
 public.erp_event_agenda_write_v2(uuid,date,text,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
