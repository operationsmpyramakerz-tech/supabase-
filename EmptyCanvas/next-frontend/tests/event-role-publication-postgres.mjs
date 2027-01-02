import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const db=new PGlite();
const [event,other,robotics,science,member,secondMember] = Array.from({length:6},randomUUID);
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create table events(id uuid primary key,is_archived bool default false,status text,event_start_date timestamptz,event_end_date timestamptz,
event_name text,venue_name text,governorate text,location_url text,contact_email text,projects jsonb default '[]',working_cost numeric default 0,transport_cost numeric default 20,total_cost numeric default 20);
create table event_team_members(id uuid primary key,is_active bool,role text not null default 'instructor' check(role in ('instructor','usher','organizer')),name text,email text);
create table event_team_public_accounts(id uuid primary key,member_id uuid references event_team_members(id),password_hash text);
insert into events(id,status,event_start_date,event_end_date,event_name,governorate) values
 ('${event}','submitted',current_date+2,current_date+3,'Test Agenda','Cairo'),
 ('${other}','submitted',current_date+2,current_date+3,'Other event','Cairo');
insert into event_team_members values ('${member}',true,'instructor','Test Staff','member@example.test'),
 ('${secondMember}',true,'instructor','Second Staff','second@example.test');`);
const sql=name => readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
for(const name of [
 "2026-12-09-event-staffing-v1.sql","2026-12-10-event-staffing-shift-coverage-v1.sql",
 "2026-12-13-event-team-member-portal.sql","2026-12-14-event-team-event-roles.sql","2026-12-15-event-station-planning.sql",
 "2026-12-16-event-staffing-readiness.sql","2026-12-16-event-team-publication-review.sql",
 "2026-12-16-event-agenda.sql","2026-12-16-event-day-invitations.sql","2026-12-16-event-staffing-daily-plan.sql","2026-12-25-event-staffing-role-costs.sql",
 "2026-12-30-event-station-members.sql","2027-01-02-event-role-publication.sql","2027-01-02-event-role-publication.sql",
])await db.exec(sql(name));
const call=async(fn,...args)=>(await db.query(`select ${fn}(${args.map((_,i)=>"$"+(i+1)).join(",")}) as result`,args)).rows[0].result;
const {day,next}=(await db.query("select (current_date+2)::text as day,(current_date+3)::text as next")).rows[0];

const plan=(role,label,qty,cost,d=day)=>call("erp_event_staffing_daily_plan_v2",event,d,role,label,qty,null,"Tester",cost,null);
await plan("instructor",null,1,500);
await plan("usher",null,2,300);
await plan(null,"Photographer",1,700,next);
const status=()=>call("erp_event_role_publication_status_v1",event);
const read=(m=member)=>call("erp_event_role_portal_read_v1",m,day.slice(0,8)+"01");
const issue=(m,email,hash)=>call("erp_event_role_email_issue_v1",event,m,email,hash,"Tester");
const publish=async()=>call("erp_event_role_publish_v1",event,"Tester",(await status()).revision);
const reply=(m,role,cost,decision="accepted",d=day)=>call("erp_event_role_portal_reply_v1",event,d,m,role,cost,decision);
assert.equal((await read()).slots.length,0);
await assert.rejects(issue(member,"member@example.test","a".repeat(64)),{code:"23514"});
await assert.rejects(call("erp_event_role_publish_v1",event,"Tester","bad"),{code:"23514"});
assert.equal((await publish()).current,true);
assert.equal((await read()).slots.length,3);
assert.equal((await read()).slots.find(x=>x.role==="instructor").unit_cost,500);
assert.equal(await issue(member,"member@example.test","a".repeat(64)),true);
assert.equal(await call("erp_event_role_email_mark_v1","a".repeat(64),"sent"),true);
assert.equal(await issue(member,"member@example.test","b".repeat(64)),false);
await assert.rejects(reply(member,"instructor",200),{code:"23514"});
await reply(member,"instructor",500);
assert.equal((await read()).applications[0].status,"accepted");
await assert.rejects(reply(secondMember,"instructor",500),{code:"23514"});
await assert.rejects(reply(member,"usher",300),{code:"23514"});
assert.equal((await call("erp_event_station_members_read_v1",event,day)).candidates[0].memberId,member);
await reply(secondMember,null,null,"declined");
assert.equal((await read(secondMember)).applications[0].status,"declined");
await reply(secondMember,"usher",300);
const custom=(await read()).slots.find(x=>x.role_label==="Photographer");await reply(member,custom.role,700,"accepted",next);
await db.query("update erp_event_staffing_needs set unit_cost=900 where event_id=$1 and duty_date=$2 and role='instructor'",[event,day]);
assert.equal((await status()).current,false);
await assert.rejects(publish(),{code:"23514"});
assert.equal((await read()).slots.find(x=>x.role==="instructor").unit_cost,500);
await db.query("update events set status='cancelled' where id=$1",[event]);
assert.equal((await read()).slots.length,0);
await assert.rejects(reply(secondMember,"usher",300),{code:"23514"});
await db.exec("set role anon");
await assert.rejects(read(),{code:"42501"});
await db.exec("reset role");
console.log("PASS: unpublished roles hidden; event-wide publishing, stale revision, one email per event, fee mismatch, capacity, one role/day, decline, custom role, station candidates, accepted fee protection, cancelled state, anonymous denial");
await db.close();
