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

const sql=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
const ddl=sql("2026-12-16-event-staffing-daily-plan.sql");
await db.exec(sql("2026-12-09-event-staffing-v1.sql"));
const {day,next,after}=(await db.query("select (current_date+2)::text as day,(current_date+3)::text as next,(current_date+4)::text as after")).rows[0];
const oldWrite=(date, action, body)=>db.query("select erp_event_staffing_write_v1($1,$2,$3,$4,$5)",[event,date,action,JSON.stringify(body),"legacy"]);
await oldWrite(day,"need",{role:"instructor",needed:4});
await oldWrite(day,"assign",{role:"instructor",memberId:member,station:"Robotics",start:"09:00",end:"10:00"});
const assignments=async()=> (await db.query("select * from erp_event_staffing_assignments")).rows;
const unchanged=await assignments();
await db.exec(ddl);
await db.exec(ddl);
const save=async({id=event,date=day,role=null,label=null,needed=2,expected=null,actor="tester"}={})=>
  (await db.query("select erp_event_staffing_daily_plan_v1($1,$2,$3,$4,$5,$6,$7) as value",
    [id,date,role,label,needed,expected,actor])).rows[0].value;
const plan=async(id,date)=> (await db.query("select role, needed from erp_event_staffing_needs where event_id=$1 and duty_date=$2 order by role",[id,date])).rows;
assert.deepEqual(await plan(event,day),[{role:"instructor",needed:4}]);
await db.exec("set role service_role");
await save({role:"instructor",expected:4,needed:7});
await save({role:"usher",needed:5});
const custom=(await save({label:"   Lead   Photographer  ",needed:3})).role;
assert.match(custom,/^daily:[0-9a-f-]{36}$/);
assert.equal((await db.query("select label from erp_event_staffing_daily_roles")).rows[0].label,"Lead Photographer");
await assert.rejects(save({label:"lead photographer"}),{code:"23514"});
await assert.rejects(save({label:"instructors"}),{code:"22023"});
await assert.rejects(save({id:other,role:custom}),{code:"22023"});
await assert.rejects(save({role:"instructor",needed:8,expected:4}),{code:"23514"});
await assert.rejects(save({date:after,role:"usher"}),{code:"22023"});
await assert.rejects(save({role:"organizer",needed:101}),{code:"22023"});
await save({role:custom,date:next,needed:1});
await save({role:custom,expected:3,needed:0});
assert.deepEqual(await plan(event,day),[{role:"instructor",needed:7},{role:"usher",needed:5}]);
assert.deepEqual(await plan(event,next),[{role:custom,needed:1}]);
assert.deepEqual(await plan(other,next),[]);
assert.deepEqual(await assignments(),unchanged);
await db.exec("reset role; set role authenticated");
await assert.rejects(save({role:"organizer"}),{code:"42501"});
await assert.rejects(db.query("select * from erp_event_staffing_daily_roles"),{code:"42501"});
await db.exec("reset role;");
await db.query("update events set status='cancelled' where id=$1",[event]);
await assert.rejects(save({role:"organizer"}),{code:"23514"});
await db.close();
console.log("Daily requirements: old plans preserved; custom roles scoped; dates independent; grants, edits, removals and stale writes verified.");
