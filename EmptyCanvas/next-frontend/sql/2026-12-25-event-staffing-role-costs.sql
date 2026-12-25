begin;
-- Existing requirements and invitations remain intact; NULL is not zero and
-- existing event-wide invitations are never attributed to an arbitrary role.
alter table public.erp_event_staffing_needs
  add column if not exists unit_cost numeric(12,2) check (unit_cost between 0 and 1000000);
alter table public.erp_event_day_invites add column if not exists role_key text;
alter table public.erp_event_day_invites add column if not exists role_label text;
grant select (role_key,role_label) on public.erp_event_day_invites to service_role;

create or replace function public.erp_event_staffing_daily_plan_v2(
  p_event uuid,p_day date,p_role text,p_label text,p_needed integer,
  p_expected integer,p_actor text,p_unit_cost numeric,p_expected_cost numeric
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public set timezone='UTC' as $$
declare current_cost numeric; saved jsonb; role_key text;
begin
  -- Lock the same event as the original plan and invitation RPC.
  perform 1 from public.events where id=p_event for update;
  if not found then raise exception using errcode='P0002', message='Event was not found.'; end if;
  if p_needed > 0 and (p_unit_cost is null or p_unit_cost not between 0 and 1000000
       or p_unit_cost <> round(p_unit_cost,2)) then
    raise exception using errcode='22023',message='Enter a cost per person from 0 to 1,000,000 EGP (up to two decimals).';
  end if;
  select n.unit_cost into current_cost from public.erp_event_staffing_needs n
    where n.event_id=p_event and n.duty_date=p_day and n.role=p_role;
  if current_cost is distinct from p_expected_cost then
    raise exception using errcode='23514',message='The staffing cost changed. Refresh and review it.';
  end if;
  if p_needed=0 and exists(select 1 from public.erp_event_day_invites i
     where i.event_id=p_event and i.duty_date=p_day and i.role_key=p_role) then
    raise exception using errcode='23514',message='This role has invitation history. Keep its requirement to preserve the responses.';
  end if;
  saved:=public.erp_event_staffing_daily_plan_v1(p_event,p_day,p_role,p_label,p_needed,p_expected,p_actor);
  role_key:=saved->>'role';
  if p_needed>0 then
    update public.erp_event_staffing_needs n set unit_cost=p_unit_cost
      where n.event_id=p_event and n.duty_date=p_day and n.role=role_key;
  end if;
  return saved;
end;
$$;

create or replace function public.erp_event_day_invite_issue_v2(
  p_event uuid,p_day date,p_member uuid,p_email text,p_hash text,p_actor text,
  p_role text,p_role_label text
) returns boolean language plpgsql security definer
set search_path=pg_catalog,public set timezone='UTC' as $$
declare actual_label text; issued boolean;
begin
  perform 1 from public.events where id=p_event for update;
  if not found then raise exception using errcode='23514',message='Event not found.'; end if;
  if p_role is not null then
    select case n.role when 'instructor' then 'Instructors' when 'usher' then 'Ushers'
      when 'organizer' then 'Organizers' else r.label end into actual_label
    from public.erp_event_staffing_needs n left join public.erp_event_staffing_daily_roles r
      on r.event_id=n.event_id and 'daily:'||r.id::text=n.role
    where n.event_id=p_event and n.duty_date=p_day and n.role=p_role and n.needed>0;
    if actual_label is null or actual_label is distinct from p_role_label then
      raise exception using errcode='23514',message='This role changed. Refresh and review the invitation.';
    end if;
  elsif p_role_label is not null then
    raise exception using errcode='22023',message='Select a valid role.';
  end if;
  issued:=public.erp_event_day_invite_issue_v1(p_event,p_day,p_member,p_email,p_hash,p_actor);
  if issued then
    update public.erp_event_day_invites set role_key=p_role,role_label=actual_label where token_hash=p_hash;
  end if;
  return issued;
end;
$$;

create or replace function public.erp_event_day_invite_reply_v2(p_hash text,p_reply text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb; label text;
begin
  result:=public.erp_event_day_invite_reply_v1(p_hash,p_reply);
  if result is null then return null; end if;
  select role_label into label from public.erp_event_day_invites where token_hash=p_hash;
  return result||jsonb_build_object('roleLabel',label);
end;
$$;
revoke all on function public.erp_event_staffing_daily_plan_v2(uuid,date,text,text,integer,integer,text,numeric,numeric),
  public.erp_event_day_invite_issue_v2(uuid,date,uuid,text,text,text,text,text),
  public.erp_event_day_invite_reply_v2(text,text) from public,anon,authenticated,service_role;
grant execute on function public.erp_event_staffing_daily_plan_v2(uuid,date,text,text,integer,integer,text,numeric,numeric),
  public.erp_event_day_invite_issue_v2(uuid,date,uuid,text,text,text,text,text),
  public.erp_event_day_invite_reply_v2(text,text) to service_role;
notify pgrst,'reload schema';
commit;
