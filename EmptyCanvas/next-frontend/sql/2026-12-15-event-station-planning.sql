-- Apply after Event Staffing Shift Coverage and Event Team Member Portal.
begin;
alter table public.events alter column governorate drop not null, alter column location_url drop not null;

create or replace function public.erp_event_station_plan_v1(
  p_event uuid, p_day date, p_start time, p_end time, p_project jsonb, p_needs jsonb, p_actor text
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public set timezone='UTC' as $$
declare
  ev public.events%rowtype;
  current_projects jsonb;
  matched jsonb;
  requirement jsonb;
  place_name text := '';
  role_name text;
  quantity_needed integer;
  previous_needed integer;
  added_cost numeric;
  add_project boolean := false;
begin
  if coalesce(length(p_actor),0) not between 1 and 120 or p_day is null or p_start is null or p_end is null
     or p_start >= p_end or p_end >= '24:00'::time
     or jsonb_typeof(p_needs) is distinct from 'array' then
    raise exception using errcode='22023', message='Invalid station or staffing details.';
  end if;
  if jsonb_array_length(p_needs) not between 1 and 3 then
    raise exception using errcode='22023', message='Choose at least one role.';
  end if;
  select * into ev from public.events where id=p_event for update;
  if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
  if ev.is_archived is true or ev.status::text not in ('submitted','in_progress') then
    raise exception using errcode='23514',message='This event cannot be changed.';
  end if;
  if ev.event_start_date is null or p_day not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date then
    raise exception using errcode='22023',message='Pick a date within the event.';
  end if;
  if p_project is not null then
    current_projects := to_jsonb(ev.projects);
    if current_projects is null or current_projects = 'null'::jsonb then current_projects := '[]'::jsonb; end if;
    if jsonb_typeof(current_projects) <> 'array' then
      raise exception using errcode='23514',message='The existing projects need to be reviewed before adding a station.';
    end if;
    select entry into matched from jsonb_array_elements(current_projects) entry
      where coalesce(entry->>'componentId',entry->>'component_id')=p_project->>'componentId' limit 1;
    place_name := btrim(coalesce(matched->>'title', matched->>'name', p_project->>'title', ''));
    if length(place_name) not between 1 and 140 then
      raise exception using errcode='22023', message='The station name must be between 1 and 140 characters.';
    end if;
    if matched is null then
      if jsonb_array_length(current_projects) >= 50 then
        raise exception using errcode='23514',message='This event already has the maximum of 50 projects.';
      end if;
      if exists(select 1 from jsonb_array_elements(current_projects) entry
        where lower(btrim(coalesce(entry->>'title',entry->>'name','')))=lower(place_name)) then
        raise exception using errcode='23514',message='A different project uses this station name.';
      end if;
      add_project := true;
    end if;
  end if;
  if exists(select 1 from jsonb_array_elements(p_needs) item group by item->>'role' having count(*)>1) then
    raise exception using errcode='22023',message='Each role may appear only once per shift.';
  end if;
  for requirement in select value from jsonb_array_elements(p_needs) loop
    role_name := requirement->>'role';
    quantity_needed := (requirement->>'needed')::integer;
    if role_name is null or role_name not in ('instructor','usher','organizer')
      or (p_project is null and role_name='instructor') or quantity_needed is null or quantity_needed not between 1 and 100 then
      raise exception using errcode='22023',message='Choose a valid role and a count from 1 to 100.';
    end if;
    select needed into previous_needed from public.erp_event_staffing_shift_targets
      where event_id=p_event and duty_date=p_day and role=role_name and station_key=lower(place_name)
        and starts_at=p_start and ends_at=p_end;
    if previous_needed is not null and previous_needed<>quantity_needed then
      raise exception using errcode='23514',message='This role already has a target for this shift. Change it from Staffing.';
    end if;
    if previous_needed is null then
      if exists(select 1 from public.erp_event_team_open_days where event_id=p_event and duty_date=p_day) then
        raise exception using errcode='23514',message='Stop taking requests for this day in Staffing before adding new openings.';
      end if;
      perform public.erp_event_staffing_shifts_write_v1(p_event,p_day,'shift-target',
        jsonb_build_object('station',place_name,'role',role_name,'start',p_start,'end',p_end,'needed',quantity_needed),p_actor);
    end if;
  end loop;
  if add_project then
    added_cost := (p_project->>'workingCost')::numeric;
    -- Populate through the table row type for compatibility with either JSON or JSONB projects.
    update public.events set
      projects=(jsonb_populate_record(null::public.events,jsonb_build_object('projects',current_projects||jsonb_build_array(p_project)))).projects,
      working_cost=coalesce(ev.working_cost,0)+added_cost,
      total_cost=coalesce(ev.working_cost,0)+added_cost+coalesce(ev.transport_cost,0)
    where id=p_event;
  end if;
  return jsonb_build_object('saved',true,'projectAdded',add_project);
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception using errcode='22023',message='Invalid station or staffing values.';
end;
$$;
revoke all on function public.erp_event_station_plan_v1(uuid,date,time,time,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.erp_event_station_plan_v1(uuid,date,time,time,jsonb,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
