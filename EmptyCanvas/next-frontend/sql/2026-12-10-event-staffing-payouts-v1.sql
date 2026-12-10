begin;
create table if not exists public.erp_event_staffing_payouts (
 assignment_id uuid primary key references public.erp_event_staffing_assignments(id) on delete restrict,
 amount_piastres integer not null check (amount_piastres between 0 and 100000000),
 state text not null default 'draft' check (state in ('draft','approved','paid')),
 updated_by text not null,
 updated_at timestamptz not null default now(),
 approved_attendance text check (approved_attendance in ('present','late')),
 approved_at timestamptz,
 approved_by text,
 paid_at timestamptz,
 paid_by text,
 check ((state='draft' and approved_attendance is null and approved_at is null and approved_by is null) or
   (state in ('approved','paid') and approved_attendance is not null and approved_at is not null and approved_by is not null)),
 check ((state<>'paid' and paid_at is null and paid_by is null) or
   (state='paid' and paid_at is not null and paid_by is not null))
);
alter table public.erp_event_staffing_payouts enable row level security;
revoke all on public.erp_event_staffing_payouts from public,anon,authenticated,service_role;

create or replace function public.erp_event_staffing_payout_read_v1(p_event uuid,p_date date)
returns jsonb language sql stable security definer
set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object(
  'id',a.id,'name',a.member_name,'role',a.role,'station',a.station,'start',a.starts_at,'end',a.ends_at,
  'response',a.response,'attendance',a.attendance,'amount',p.amount_piastres,'state',coalesce(p.state,'draft'),
  'approvedAttendance',p.approved_attendance,'paidAt',p.paid_at
 ) order by a.starts_at,a.member_name,a.id),'[]'::jsonb)
 from public.erp_event_staffing_assignments a
 left join public.erp_event_staffing_payouts p on p.assignment_id=a.id
 where a.event_id=p_event and a.duty_date=p_date and (a.response<>'declined' or p.assignment_id is not null);
$$;

create or replace function public.erp_event_staffing_payout_write_v1(
 p_event uuid,p_date date,p_action text,p_payload jsonb,p_actor text
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public set timezone='UTC' as $$
declare
 ev public.events%rowtype;
 a public.erp_event_staffing_assignments%rowtype;
 p public.erp_event_staffing_payouts%rowtype;
 entry jsonb;
 entries jsonb;
 payout_id uuid;
 amount int;
 expected int;
 n int := 0;
begin
 if coalesce(length(p_actor),0) not between 1 and 120 or p_date is null or
   p_action is null or p_action not in ('rate','approve-present','approve-late','reopen','mark-paid') then
   raise exception using errcode='22023',message='Invalid payout request.';
 end if;
 select * into ev from public.events where id=p_event for update;
 if not found then raise exception using errcode='P0002',message='Event not found.'; end if;
 if ev.is_archived is true or ev.status::text='cancelled' then
   raise exception using errcode='23514',message='Payouts are read-only for an archived or cancelled event.';
 end if;
 if ev.event_start_date is null or p_date not between ev.event_start_date::date and coalesce(ev.event_end_date,ev.event_start_date)::date then
   raise exception using errcode='22023',message='Pick a date within the event.';
 end if;
 if p_action in ('approve-present','approve-late','mark-paid') and p_date > (now() at time zone 'Africa/Cairo')::date then
   raise exception using errcode='23514',message='Record attendance on the event day before approving or recording a payment.';
 end if;
 if p_action='approve-present' then
   entries := p_payload->'rows';
   if coalesce(jsonb_typeof(entries),'') <> 'array' then
     raise exception using errcode='22023',message='Select present payouts to approve.';
   end if;
   if jsonb_array_length(entries) not between 1 and 1000 then
     raise exception using errcode='22023',message='Select from 1 to 1,000 payouts.';
   end if;
 else entries := jsonb_build_array(p_payload);
 end if;
 for entry in select value from jsonb_array_elements(entries) loop
   payout_id := (entry->>'id')::uuid;
   expected := (entry->>'expectedAmount')::int;
   select * into a from public.erp_event_staffing_assignments
     where event_id=p_event and duty_date=p_date and id=payout_id for update;
   if not found then raise exception using errcode='P0002',message='This assignment was not found on the selected day.'; end if;
   select * into p from public.erp_event_staffing_payouts where assignment_id=a.id for update;
   if p.amount_piastres is distinct from expected then
     raise exception using errcode='23P01',message='The saved payout amount changed. Refresh before continuing.';
   end if;
   if p_action='rate' then
     amount := (entry->>'amount')::int;
     if amount is null or amount not between 0 and 100000000 or a.response='declined' then
       raise exception using errcode='22023',message='Enter a valid amount for an active assignment.';
     end if;
     if coalesce(p.state,'draft')<>'draft' then
       raise exception using errcode='23514',message='Reopen an approved amount before editing it. Paid amounts cannot be changed.';
     end if;
     insert into public.erp_event_staffing_payouts(assignment_id,amount_piastres,updated_by)
       values(a.id,amount,p_actor)
       on conflict(assignment_id) do update set amount_piastres=excluded.amount_piastres,updated_by=excluded.updated_by,updated_at=now();
   elsif p_action='reopen' then
     if p.state is distinct from 'approved' then raise exception using errcode='23514',message='Only approved, unpaid rows can be reopened.'; end if;
     update public.erp_event_staffing_payouts set state='draft',approved_at=null,approved_by=null,approved_attendance=null,
       updated_at=now(),updated_by=p_actor where assignment_id=a.id;
   elsif p_action='mark-paid' then
     if p.state is distinct from 'approved' or a.response<>'confirmed' or a.attendance is distinct from p.approved_attendance then
       raise exception using errcode='23514',message='Approve the current attendance and amount before recording payment.';
     end if;
     update public.erp_event_staffing_payouts set state='paid',paid_at=now(),paid_by=p_actor,
       updated_at=now(),updated_by=p_actor where assignment_id=a.id;
   else
     if p.state is distinct from 'draft' or p.amount_piastres<=0 or a.response<>'confirmed'
       or a.attendance is distinct from (case when p_action='approve-late' then 'late' else 'present' end) then
       raise exception using errcode='23514',message='Attendance or payout changed. Refresh and review this row.';
     end if;
     update public.erp_event_staffing_payouts set state='approved',approved_attendance=a.attendance,
       approved_at=now(),approved_by=p_actor,updated_at=now(),updated_by=p_actor where assignment_id=a.id;
   end if;
   n:=n+1;
 end loop;
 return jsonb_build_object('saved',n);
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='22023',message='Invalid payout values.';
end
$$;

revoke all on function public.erp_event_staffing_payout_read_v1(uuid,date) from public,anon,authenticated;
revoke all on function public.erp_event_staffing_payout_write_v1(uuid,date,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.erp_event_staffing_payout_read_v1(uuid,date) to service_role;
grant execute on function public.erp_event_staffing_payout_write_v1(uuid,date,text,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
