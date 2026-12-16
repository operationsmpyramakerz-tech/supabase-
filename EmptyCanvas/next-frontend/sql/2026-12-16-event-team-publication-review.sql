begin;

-- Preview and the member portal use the same eligibility and capacity rules.
-- This view is deliberately private, including rows that aren't published.
create or replace view public.erp_event_team_publishable_slots_v1 as
select t.*, e.event_name, e.venue_name, e.governorate, t.needed - (
  select count(distinct a.member_id)::int
  from public.erp_event_staffing_assignments a
  where a.event_id=t.event_id and a.duty_date=t.duty_date and a.role=t.role
    and lower(btrim(a.station))=t.station_key and a.starts_at=t.starts_at and a.ends_at=t.ends_at
    and a.response in ('confirmed','pending')
) as remaining
from public.erp_event_staffing_shift_targets t
join public.events e on e.id=t.event_id
where e.is_archived is not true and e.status::text in ('submitted','in_progress')
  and t.duty_date between e.event_start_date::date and coalesce(e.event_end_date,e.event_start_date)::date
  and (t.duty_date+t.starts_at) at time zone 'Africa/Cairo' > now();

revoke all on public.erp_event_team_publishable_slots_v1 from public, anon, authenticated, service_role;

create or replace view public.erp_event_team_open_slots_v1 as
select candidate.*
from public.erp_event_team_publishable_slots_v1 candidate
join public.erp_event_team_open_days d using(event_id,duty_date);

revoke all on public.erp_event_team_open_slots_v1 from public, anon, authenticated, service_role;

create or replace function public.erp_event_team_publish_preview_v1(p_event uuid,p_day date)
returns jsonb language sql stable security definer
set search_path=pg_catalog,public set timezone='UTC' as $$
  with snapshot as (
    select jsonb_build_object(
      'eventId', e.id, 'day', p_day, 'eventName', e.event_name, 'venue', e.venue_name, 'governorate', e.governorate,
      'slots', coalesce((select jsonb_agg(jsonb_build_object(
        'role', slot.role, 'station', slot.station, 'start', slot.starts_at, 'end', slot.ends_at, 'remaining', slot.remaining
      ) order by slot.starts_at,slot.ends_at,slot.station_key,slot.role)
      from public.erp_event_team_publishable_slots_v1 slot
      where slot.event_id=e.id and slot.duty_date=p_day and slot.remaining>0), '[]'::jsonb)
    ) as body
    from public.events e
    where e.id=p_event and e.is_archived is not true and e.status::text in ('submitted','in_progress')
      and p_day between e.event_start_date::date and coalesce(e.event_end_date,e.event_start_date)::date
  )
  select body || jsonb_build_object(
    'revision', encode(sha256(convert_to(body::text,'UTF8')),'hex'),
    'published', exists(select 1 from public.erp_event_team_open_days where event_id=p_event and duty_date=p_day)
  ) from snapshot;
$$;

create or replace function public.erp_event_team_publish_reviewed_v1(p_event uuid,p_day date,p_revision text,p_actor text)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,public set timezone='UTC' as $$
declare preview jsonb;
begin
  if p_revision is null or p_revision !~ '^[0-9a-f]{64}$'
    or coalesce(length(p_actor),0) not between 1 and 120 then
    raise exception using errcode='22023',message='Review the openings before publishing.';
  end if;
  -- Same lock used by the staffing writers and the existing publication RPC.
  perform 1 from public.events where id=p_event for update;
  if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
  preview := public.erp_event_team_publish_preview_v1(p_event,p_day);
  if preview is null then raise exception using errcode='23514',message='This event day is closed.'; end if;
  if (preview->>'published')::boolean then
    return jsonb_build_object('saved',true,'alreadyPublished',true);
  end if;
  if preview->>'revision' is distinct from p_revision then
    raise exception using errcode='23514',message='Available openings changed. Refresh the preview before publishing.';
  end if;
  if jsonb_array_length(preview->'slots')=0 then
    raise exception using errcode='23514',message='There are no future openings to publish for this day.';
  end if;
  return public.erp_event_team_portal_write_v1(p_event,p_day,'publish','{}'::jsonb,null,p_actor);
end;
$$;

revoke all on function public.erp_event_team_publish_preview_v1(uuid,date),
  public.erp_event_team_publish_reviewed_v1(uuid,date,text,text) from public, anon, authenticated, service_role;
grant execute on function public.erp_event_team_publish_preview_v1(uuid,date),
  public.erp_event_team_publish_reviewed_v1(uuid,date,text,text) to service_role;

notify pgrst, 'reload schema';
commit;
