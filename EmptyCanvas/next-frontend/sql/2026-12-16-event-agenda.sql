begin;

create table if not exists public.erp_event_agenda_slots (
 id uuid primary key default gen_random_uuid(),
 event_id uuid not null references public.events(id) on delete cascade,
 duty_date date not null,
 starts_at time not null,
 ends_at time not null check (ends_at > starts_at and ends_at < '24:00'::time),
 label text not null default '' check (length(label)<=80),
 revision uuid not null default gen_random_uuid(),
 updated_by text not null,
 unique(event_id,duty_date,starts_at,ends_at)
);
alter table public.erp_event_agenda_slots enable row level security;
revoke all on public.erp_event_agenda_slots from public,anon,authenticated,service_role;
alter table public.erp_event_staffing_shift_targets
 add column if not exists agenda_slot_id uuid references public.erp_event_agenda_slots(id) on delete cascade,
 add column if not exists agenda_component_id uuid;
create index if not exists erp_event_staffing_agenda_slot on public.erp_event_staffing_shift_targets(agenda_slot_id)
 where agenda_slot_id is not null;

create or replace function public.erp_event_agenda_read_v1(p_event uuid,p_day date)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
   'published',exists(select 1 from public.erp_event_team_open_days where event_id=p_event and duty_date=p_day),
   'legacyTargets',(select count(*) from public.erp_event_staffing_shift_targets t where t.event_id=p_event
     and t.duty_date=p_day and t.agenda_slot_id is null and t.station_key<>''),
   'slots',coalesce((select jsonb_agg(jsonb_build_object(
     'id',s.id,'revision',s.revision,'label',s.label,'start',to_char(s.starts_at,'HH24:MI'),'end',to_char(s.ends_at,'HH24:MI'),
     'stations',coalesce((select jsonb_agg(to_jsonb(x) order by x.title) from (
       select t.agenda_component_id as "componentId",min(t.station) as title,jsonb_object_agg(t.role,t.needed) as counts
       from public.erp_event_staffing_shift_targets t where t.agenda_slot_id=s.id
       group by t.agenda_component_id
     )x),'[]'::jsonb)
   ) order by s.starts_at,s.ends_at,s.id)
   from public.erp_event_agenda_slots s where s.event_id=p_event and s.duty_date=p_day),'[]'::jsonb));
$$;

-- A station can be added without inventing a time or creating a staffing target.
create or replace function public.erp_event_add_unscheduled_station_v1(p_event uuid,p_project jsonb,p_actor text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public set timezone='UTC' as $$
declare ev public.events%rowtype; project_rows jsonb; cid uuid; title text; qty int; cost numeric;
begin
 select * into ev from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
 if ev.is_archived is true or ev.status::text not in ('submitted','in_progress') then
   raise exception using errcode='23514',message='This event is read-only.';
 end if;
 cid := (p_project->>'componentId')::uuid; title := btrim(p_project->>'title');
 qty := (p_project->>'quantity')::int; cost := (p_project->>'workingCost')::numeric;
 if coalesce(length(p_actor),0) not between 1 and 120 or cid is null or coalesce(length(title),0) not between 1 and 140
   or qty is null or qty not between 1 and 100000 or cost is null or cost not between 0 and 100000000 then
   raise exception using errcode='22023',message='Invalid project, quantity or cost.';
 end if;
 project_rows:=coalesce(nullif(to_jsonb(ev.projects),'null'::jsonb),'[]'::jsonb);
 if jsonb_typeof(project_rows)<>'array' then raise exception using errcode='23514',message='Review the existing projects first.'; end if;
 if exists(select 1 from jsonb_array_elements(project_rows) p where coalesce(p->>'componentId',p->>'component_id')=cid::text) then
   return jsonb_build_object('saved',true,'projectAdded',false);
 end if;
 if jsonb_array_length(project_rows)>=50 or exists(select 1 from jsonb_array_elements(project_rows) p
   where lower(btrim(coalesce(p->>'title',p->>'name','')))=lower(title)) then
   raise exception using errcode='23514',message='A station with this name already exists or the station limit was reached.';
 end if;
 project_rows:=project_rows||jsonb_build_array(jsonb_build_object('componentId',cid,'title',title,'quantity',qty,
   'workingCost',cost,'plannedStation',true,'description','','notes',''));
 update public.events set projects=(jsonb_populate_record(null::public.events,jsonb_build_object('projects',project_rows))).projects,
   working_cost=coalesce(ev.working_cost,0)+cost,
   total_cost=coalesce(ev.working_cost,0)+cost+coalesce(ev.transport_cost,0)
 where id=p_event;
 return jsonb_build_object('saved',true,'projectAdded',true);
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='22023',message='Invalid station values.';
end;
$$;

create or replace function public.erp_event_agenda_write_v1(p_event uuid,p_day date,p_action text,p_body jsonb,p_actor text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public set timezone='UTC' as $$
declare
 ev public.events%rowtype; oldslot public.erp_event_agenda_slots%rowtype; target public.erp_event_staffing_shift_targets%rowtype;
 slot_id uuid; ver uuid; start_at time; end_at time; title text; cid uuid; label_text text;
 station jsonb; need record; desired jsonb:='[]'::jsonb; candidate jsonb; keep jsonb; count_planned int; projects jsonb;
begin
 if p_day is null or p_action is null or p_action not in ('save','delete') or coalesce(length(p_actor),0) not between 1 and 120
    or jsonb_typeof(p_body) is distinct from 'object' then
   raise exception using errcode='22023',message='Invalid agenda request.';
 end if;
 select * into ev from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
 if ev.is_archived is true or ev.status::text not in ('submitted','in_progress') then
   raise exception using errcode='23514',message='This event is read-only.';
 end if;
 if ev.event_start_date is null or p_day not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date then
   raise exception using errcode='22023',message='Pick a date within the event.';
 end if;
 if exists(select 1 from public.erp_event_team_open_days where event_id=p_event and duty_date=p_day) then
   raise exception using errcode='23514',message='Stop taking requests in Staffing before editing this day.';
 end if;
 slot_id:=(p_body->>'id')::uuid; ver:=(p_body->>'revision')::uuid;
 if slot_id is not null then
   select * into oldslot from public.erp_event_agenda_slots where id=slot_id and event_id=p_event and duty_date=p_day;
   if not found then raise exception using errcode='P0002',message='Time slot not found for this event and date.'; end if;
   if ver is distinct from oldslot.revision then raise exception using errcode='23P01',message='This slot changed. Reload before saving.'; end if;
 elsif p_action='delete' or ver is not null then
   raise exception using errcode='22023',message='Choose an existing time slot.';
 end if;
 if p_action='save' then
   if coalesce(p_body->>'start','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or coalesce(p_body->>'end','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or jsonb_typeof(p_body->'stations') is distinct from 'array' then
     raise exception using errcode='22023',message='Enter valid Cairo times and stations.';
   end if;
   start_at:=(p_body->>'start')::time; end_at:=(p_body->>'end')::time; label_text:=btrim(coalesce(p_body->>'label',''));
   if start_at>=end_at or length(label_text)>80 or jsonb_array_length(p_body->'stations')>50 then
     raise exception using errcode='22023',message='Check the time range, title and station count.';
   end if;
   if exists(select 1 from public.erp_event_agenda_slots s where s.event_id=p_event and s.duty_date=p_day
     and s.id is distinct from slot_id and s.starts_at<end_at and s.ends_at>start_at) then
     raise exception using errcode='23P01',message='Time slots cannot overlap. Add parallel stations to the same slot.';
   end if;
   if slot_id is null and (select count(*) from public.erp_event_agenda_slots where event_id=p_event and duty_date=p_day)>=60 then
     raise exception using errcode='23514',message='The daily time-slot limit was reached.';
   end if;
   projects:=coalesce(nullif(to_jsonb(ev.projects),'null'::jsonb),'[]'::jsonb);
   if jsonb_typeof(projects)<>'array' then raise exception using errcode='23514',message='Review the existing projects first.'; end if;
   for station in select value from jsonb_array_elements(p_body->'stations') loop
     cid:=(station->>'componentId')::uuid;
     select btrim(coalesce(p->>'title',p->>'name','')) into title from jsonb_array_elements(projects) p
       where coalesce(p->>'componentId',p->>'component_id')=cid::text limit 1;
     if not found or coalesce(length(title),0) not between 1 and 140
       or jsonb_typeof(station->'counts') is distinct from 'object'
       or exists(select 1 from jsonb_array_elements(desired) d where d->>'componentId'=cid::text or d->>'key'=lower(title)) then
       raise exception using errcode='22023',message='Choose each station from this event only once.';
     end if;
     count_planned:=0;
     for need in select key,value from jsonb_each(station->'counts') loop
       if need.key not in ('instructor','usher','organizer') or jsonb_typeof(need.value)<>'number'
          or need.value::text !~ '^(0|[1-9][0-9]?|100)$' then
         raise exception using errcode='22023',message='Use whole role counts from 0 to 100.';
       end if;
       if need.value::int > 0 then
         count_planned:=count_planned+1;
         desired:=desired||jsonb_build_array(jsonb_build_object('componentId',cid,'station',title,'key',lower(title),
           'role',need.key,'needed',need.value));
       end if;
     end loop;
     if count_planned=0 then raise exception using errcode='22023',message='Enter at least one required person for each station.'; end if;
   end loop;
 end if;
 -- Never detach an existing request or assignment from its date/role/station/time.
 for target in select * from public.erp_event_staffing_shift_targets t where t.agenda_slot_id=slot_id loop
   select d into keep from jsonb_array_elements(desired) d where d->>'role'=target.role and d->>'key'=target.station_key
     and target.starts_at=start_at and target.ends_at=end_at;
   if keep is null then
     if exists(select 1 from public.erp_event_staffing_assignments a where a.event_id=p_event and a.duty_date=p_day
         and a.role=target.role and lower(btrim(a.station))=target.station_key and a.starts_at=target.starts_at and a.ends_at=target.ends_at)
       or exists(select 1 from public.erp_event_team_join_requests j where j.event_id=p_event and j.duty_date=p_day
         and j.role=target.role and j.station_key=target.station_key and j.starts_at=target.starts_at and j.ends_at=target.ends_at) then
       raise exception using errcode='23514',message='This slot has requests or assignments. Keep their station, role and time unchanged.';
     end if;
     delete from public.erp_event_staffing_shift_targets t where t.agenda_slot_id=slot_id and t.role=target.role and t.station_key=target.station_key;
   elsif (keep->>'needed')::int < target.needed and (keep->>'needed')::int < (
     select count(distinct a.member_id) from public.erp_event_staffing_assignments a where a.event_id=p_event and a.duty_date=p_day
       and a.role=target.role and lower(btrim(a.station))=target.station_key and a.starts_at=target.starts_at and a.ends_at=target.ends_at
       and a.response in ('confirmed','pending')) then
     raise exception using errcode='23514',message='The headcount cannot be lower than the reserved or confirmed places.';
   end if;
 end loop;
 if p_action='delete' then
   delete from public.erp_event_agenda_slots where id=slot_id;
   return jsonb_build_object('saved',true);
 end if;
 if slot_id is null then
   insert into public.erp_event_agenda_slots(event_id,duty_date,starts_at,ends_at,label,updated_by)
   values(p_event,p_day,start_at,end_at,label_text,p_actor) returning id into slot_id;
 else
   update public.erp_event_agenda_slots set starts_at=start_at,ends_at=end_at,label=label_text,updated_by=p_actor,revision=gen_random_uuid() where id=slot_id;
 end if;
 for candidate in select value from jsonb_array_elements(desired) loop
   -- A matching old manual target can be adopted only with its original number.
   -- Different times/roles on older events are never silently overwritten.
   if exists(select 1 from public.erp_event_staffing_shift_targets t where t.event_id=p_event and t.duty_date=p_day
       and t.station_key=candidate->>'key' and t.starts_at<end_at and t.ends_at>start_at
       and t.agenda_slot_id is distinct from slot_id
       and (t.starts_at<>start_at or t.ends_at<>end_at or
         (t.role=candidate->>'role' and t.needed<>(candidate->>'needed')::int))) then
     raise exception using errcode='23P01',message='This station overlaps an existing staffing target. Match its time and count, or choose another time.';
   end if;
   insert into public.erp_event_staffing_shift_targets(event_id,duty_date,role,station,starts_at,ends_at,needed,updated_by,agenda_slot_id,agenda_component_id)
   values(p_event,p_day,candidate->>'role',candidate->>'station',start_at,end_at,(candidate->>'needed')::int,p_actor,slot_id,(candidate->>'componentId')::uuid)
   on conflict(event_id,duty_date,role,station_key,starts_at,ends_at) do update set
     needed=excluded.needed, agenda_slot_id=excluded.agenda_slot_id, agenda_component_id=excluded.agenda_component_id,
     updated_at=now(), updated_by=excluded.updated_by;
 end loop;
 return jsonb_build_object('saved',true,'id',slot_id);
exception when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
 raise exception using errcode='22023',message='Invalid agenda values.';
end;
$$;

-- Expose the slot owner to the internal Staffing and Stations pages only.
create or replace function public.erp_event_staffing_shifts_read_v1(p_event uuid,p_date date)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
  'targets',coalesce((select jsonb_agg(jsonb_build_object(
    'role',t.role,'station',t.station,'starts_at',t.starts_at,'ends_at',t.ends_at,'needed',t.needed,'agenda_slot_id',t.agenda_slot_id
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
   if exists(select 1 from public.erp_event_staffing_shift_targets t where t.event_id=p_event and t.duty_date=p_date
       and t.station_key=lower(place_name) and t.role=role_name and t.starts_at<finish_at and t.ends_at>start_at
       and t.agenda_slot_id is not null) then
     raise exception using errcode='23514',message='Edit the station headcount from Agenda.';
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


revoke all on function public.erp_event_agenda_read_v1(uuid,date),
 public.erp_event_agenda_write_v1(uuid,date,text,jsonb,text),
 public.erp_event_add_unscheduled_station_v1(uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.erp_event_agenda_read_v1(uuid,date),
 public.erp_event_agenda_write_v1(uuid,date,text,jsonb,text),
 public.erp_event_add_unscheduled_station_v1(uuid,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
