-- Soft-delete is distinct from archive and preserves linked records.
-- Run after optional Event History v1; also installs its audit table if absent.
begin;
alter table public.events add column if not exists deleted_at timestamptz;
alter table public.events drop constraint if exists erp_deleted_event_hidden_v1;
alter table public.events add constraint erp_deleted_event_hidden_v1
  check (deleted_at is null or is_archived is true);
create table if not exists public.erp_event_history_v1 (
  id bigint generated always as identity primary key,
  event_id uuid not null,
  action text not null check (action in ('created','edited','status_changed','archived','restored','deleted')),
  recorded_at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  actor_name_encoded text,
  from_status text,
  to_status text
);
create index if not exists erp_event_history_v1_event_idx
  on public.erp_event_history_v1 (event_id, id desc);
alter table public.erp_event_history_v1 enable row level security;
revoke all on public.erp_event_history_v1 from public, anon, authenticated;
grant select on public.erp_event_history_v1 to service_role;
drop policy if exists erp_event_history_service_read on public.erp_event_history_v1;
create policy erp_event_history_service_read on public.erp_event_history_v1
  for select to service_role using (true);

-- Upgrade existing history installations without discarding history.
alter table public.erp_event_history_v1 drop constraint if exists erp_event_history_v1_action_check;
alter table public.erp_event_history_v1 add constraint erp_event_history_v1_action_check
  check (action in ('created','edited','status_changed','archived','restored','deleted'));

-- Prevent unrelated writers from reviving or mutating a deleted event.
create or replace function public.erp_guard_event_deletion_v1()
returns trigger language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'UPDATE' and old.deleted_at is not null then
    raise exception 'Deleted events are read-only' using errcode = '23514';
  end if;
  if new.deleted_at is not null
    and (tg_op <> 'UPDATE' or current_setting('role', true) is distinct from 'service_role') then
    raise exception 'Only ERP may mark an existing event deleted' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.erp_guard_event_deletion_v1() from public, anon, authenticated;
drop trigger if exists erp_guard_event_deletion_v1 on public.events;
create trigger erp_guard_event_deletion_v1 before insert or update on public.events
  for each row execute function public.erp_guard_event_deletion_v1();

create or replace function public.erp_capture_event_history_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  action_name text;
  headers jsonb;
  actor_id_text text;
  actor_name_text text;
  previous jsonb;
  next_row jsonb := to_jsonb(new);
  ignored text[] := array['id','created_at','updated_at','created_by_user_id','requester_name','status','is_archived','archived_at','deleted_at'];
begin
  -- Only the ERP server's service-role requests can attach actor headers.
  if current_setting('role', true) = 'service_role' then
    headers := nullif(current_setting('request.headers', true), '')::jsonb;
    actor_id_text := headers ->> 'x-erp-event-actor-id';
    if actor_id_text ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      actor_name_text := nullif(left(headers ->> 'x-erp-event-actor-name', 3000), '');
    else
      actor_id_text := null;
    end if;
  end if;

  if tg_op = 'INSERT' then
    action_name := 'created';
    actor_id_text := coalesce(actor_id_text, next_row ->> 'created_by_user_id');
  else
    previous := to_jsonb(old);
    if old.deleted_at is null and new.deleted_at is not null then
      action_name := 'deleted';
    elsif coalesce(next_row ->> 'is_archived', 'false') is distinct from coalesce(previous ->> 'is_archived', 'false') then
      action_name := case when next_row ->> 'is_archived' = 'true' then 'archived' else 'restored' end;
    elsif next_row ->> 'status' is distinct from previous ->> 'status' then
      action_name := 'status_changed';
    elsif (next_row - ignored) is distinct from (previous - ignored) then
      action_name := 'edited';
    else
      return new;
    end if;
  end if;

  insert into public.erp_event_history_v1 (
    event_id, action, actor_id, actor_name_encoded, from_status, to_status
  ) values (
    new.id, action_name,
    case when actor_id_text ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then actor_id_text::uuid end,
    actor_name_text,
    case when action_name = 'status_changed' then previous ->> 'status' end,
    case when action_name in ('created','status_changed') then next_row ->> 'status' end
  );
  return new;
end;
$$;

revoke all on function public.erp_capture_event_history_v1() from public, anon, authenticated;
drop trigger if exists erp_capture_event_history_v1 on public.events;
create trigger erp_capture_event_history_v1 after insert or update on public.events
  for each row execute function public.erp_capture_event_history_v1();

notify pgrst, 'reload schema';
commit;
