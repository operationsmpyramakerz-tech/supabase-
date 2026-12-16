begin;

-- Read-only snapshot. Keep shift matching identical to the daily coverage screen.
-- Return only target information and counts, never identities or portal requests.
create or replace function public.erp_event_staffing_readiness_v1(p_event uuid)
returns jsonb
language sql stable security definer
set search_path = pg_catalog, public
set timezone = 'UTC'
as $$
  with bounds as (
    select id, event_start_date::date as day_from,
      coalesce(event_end_date, event_start_date)::date as day_to
    from public.events where id = p_event
  ), slots as (
    select t.duty_date, t.station, t.station_key, t.role, t.starts_at, t.ends_at,
      t.needed, count(distinct a.member_id)::integer as confirmed
    from bounds b
    join public.erp_event_staffing_shift_targets t
      on t.event_id = b.id and t.duty_date between b.day_from and b.day_to
    left join public.erp_event_staffing_assignments a
      on a.event_id = t.event_id
      and a.duty_date = t.duty_date
      and a.response = 'confirmed'
      and a.role = t.role
      and lower(btrim(a.station)) = t.station_key
      and a.starts_at = t.starts_at
      and a.ends_at = t.ends_at
    group by t.duty_date, t.station, t.station_key, t.role, t.starts_at, t.ends_at, t.needed
  )
  select jsonb_build_object('from', b.day_from, 'to', b.day_to, 'slots', coalesce((
    select jsonb_agg(jsonb_build_object(
      'day', s.duty_date, 'station', s.station, 'role', s.role, 'required', s.needed, 'confirmed', s.confirmed
    ) order by s.duty_date, s.station_key, s.starts_at, s.ends_at, s.role)
    from slots s
  ), '[]'::jsonb)) from bounds b;
$$;

revoke all on function public.erp_event_staffing_readiness_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.erp_event_staffing_readiness_v1(uuid) to service_role;

notify pgrst, 'reload schema';
commit;
