begin;

create table if not exists public.erp_event_budgets (
  event_id uuid primary key references public.events(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) <= 80),
  updated_at timestamptz not null default now(),
  updated_by text not null
);
alter table public.erp_event_budgets enable row level security;
revoke all on public.erp_event_budgets from public, anon, authenticated, service_role;

create or replace function public.erp_event_budget_read_v1(p_event uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog,public as $$
  select coalesce(
    (select jsonb_build_object('revision',revision,'lines',lines,'savedAt',updated_at)
     from public.erp_event_budgets where event_id = p_event),
    jsonb_build_object('revision',null,'lines','[]'::jsonb,'savedAt',null)
  );
$$;

create or replace function public.erp_event_budget_save_v1(p_event uuid,p_revision uuid,p_lines jsonb,p_actor text)
returns jsonb language plpgsql security definer set search_path = pg_catalog,public as $$
declare
  ev public.events%rowtype;
  row_revision uuid;
  item jsonb;
  clean_lines jsonb := '[]'::jsonb;
begin
  if coalesce(length(p_actor),0) not between 1 and 120 or jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception using errcode='22023',message='Invalid budget.';
  end if;
  if jsonb_array_length(p_lines) > 80 then
    raise exception using errcode='22023',message='Use up to 80 budget items.';
  end if;
  select * into ev from public.events where id=p_event for update;
  if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
  if ev.is_archived is true or ev.status::text = 'cancelled' then
    raise exception using errcode='23514',message='This event budget is read-only.';
  end if;
  select revision into row_revision from public.erp_event_budgets where event_id=p_event;
  if row_revision is distinct from p_revision then
    raise exception using errcode='40001',message='Budget changed. Reload it before saving.';
  end if;
  for item in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(item) is distinct from 'object'
       or coalesce(item->>'category','') not in ('team','stations','materials','transport','marketing','other')
       or jsonb_typeof(item->'name') is distinct from 'string'
       or length(btrim(item->>'name')) not between 1 and 120 or item->>'name' ~ '[[:cntrl:]]'
       or jsonb_typeof(item->'planned') is distinct from 'number'
       or coalesce(item->>'planned','') !~ '^[0-9]{1,10}$'
       or (item->'actual' is distinct from 'null'::jsonb
         and (jsonb_typeof(item->'actual') is distinct from 'number' or coalesce(item->>'actual','') !~ '^[0-9]{1,10}$')) then
      raise exception using errcode='22023',message='Invalid budget item.';
    end if;
    clean_lines := clean_lines || jsonb_build_array(jsonb_build_object(
      'category',item->>'category','name',btrim(item->>'name'),'planned',item->'planned','actual',item->'actual'
    ));
  end loop;
  insert into public.erp_event_budgets (event_id,lines,updated_by) values (p_event,clean_lines,p_actor)
  on conflict (event_id) do update set
    revision=gen_random_uuid(),lines=excluded.lines,updated_at=clock_timestamp(),updated_by=excluded.updated_by;
  return public.erp_event_budget_read_v1(p_event);
end;
$$;

revoke execute on function public.erp_event_budget_read_v1(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.erp_event_budget_save_v1(uuid,uuid,jsonb,text) from public, anon, authenticated, service_role;
grant execute on function public.erp_event_budget_read_v1(uuid) to service_role;
grant execute on function public.erp_event_budget_save_v1(uuid,uuid,jsonb,text) to service_role;
notify pgrst, 'reload schema';
commit;
