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
 "2026-12-16-event-agenda.sql","2026-12-16-event-agenda.sql",
])await db.exec(sql(name));
const call=async(fn,...args)=>(await db.query(`select ${fn}(${args.map((_,i)=>"$"+(i+1)).join(",")}) as result`,args)).rows[0].result;
const {day,next}=(await db.query("select (current_date+2)::text as day,(current_date+3)::text as next")).rows[0];
const add=(componentId,title,workingCost=50)=>call("erp_event_add_unscheduled_station_v1",event,JSON.stringify({componentId,title,quantity:1,workingCost}),"Tester");
const read=(p=event,d=day)=>call("erp_event_agenda_read_v1",p,d);
const save=(body,d=day,p=event)=>call("erp_event_agenda_write_v1",p,d,"save",JSON.stringify(body),"Tester");
const remove=(body,d=day)=>call("erp_event_agenda_write_v1",event,d,"delete",JSON.stringify(body),"Tester");
const shifts=()=>call("erp_event_staffing_shifts_read_v1",event,day);
const manual=(body,d=day)=>call("erp_event_staffing_shifts_write_v1",event,d,"shift-target",JSON.stringify(body),"Tester");
const body={start:"09:00",end:"11:00",label:"Morning",stations:[]};
const r={componentId:robotics,counts:{instructor:2}},s={componentId:science,counts:{usher:1,organizer:1}};
assert.equal((await add(robotics,"Robotics")).projectAdded,true);
assert.equal((await add(robotics,"Robotics")).projectAdded,false);
assert.equal((await add(science,"Science")).projectAdded,true);
assert.deepEqual((await db.query("select working_cost::int,total_cost::int from events where id=$1",[event])).rows,[{working_cost:100,total_cost:120}]);
assert.deepEqual((await shifts()).targets,[]);
assert.deepEqual((await read()).slots,[]);
await save(body);
let [slot]=(await read()).slots;
assert.equal(slot.label,"Morning");
assert.deepEqual(slot.stations,[]);
await assert.rejects(save({...body,start:"10:00",end:"12:00"}),{code:"23P01"});
await save(body,next);
assert.notEqual((await read(event,next)).slots[0].id,slot.id);
assert.deepEqual((await read(other)).slots,[]);
await assert.rejects(save({...body,id:slot.id,revision:slot.revision},day,other),{code:"P0002"});
await assert.rejects(save({...slot,stations:[{...r,componentId:randomUUID()}]}),{code:"22023"});
for(const counts of [{},{instructor:0},{instructor:1.25},{instructor:101},{other:1},{instructor:"2"}])
 await assert.rejects(save({...slot,stations:[{...r,counts}]}),{code:"22023"});
await assert.rejects(save({...slot,stations:[r,r]}),{code:"22023"});
await manual({role:"instructor",station:"Robotics",start:"09:00",end:"11:00",needed:1});
await assert.rejects(save({...slot,stations:[s,r]}),{code:"23P01"});
assert.deepEqual((await read()).slots[0].stations,[]);
assert.equal((await shifts()).targets.length,1); // Rollback must not leave partial placements.
await manual({role:"instructor",station:"Robotics",start:"09:00",end:"11:00",needed:2});
const general={role:"usher",station:"",start:"09:00",end:"11:00",needed:1};
await manual(general);
assert.equal((await read()).legacyTargets,1);
await save({...slot,stations:[r,s]});
await assert.rejects(save({...slot,stations:[r]}),{code:"23P01"}); // stale editor
[slot]=(await read()).slots;
assert.equal(slot.stations.length,2);
assert.equal((await read()).legacyTargets,0);
const targets=(await shifts()).targets;
assert.equal(targets.length,4); // Three Agenda roles plus untouched General Team.
assert.equal(targets.filter(x=>x.agenda_slot_id===slot.id).length,3);
await assert.rejects(manual({role:"instructor",station:"Robotics",start:"09:00",end:"11:00",needed:3}),{code:"23514"});
assert.equal((await call("erp_event_staffing_readiness_v1",event)).slots.length,4);
const review=await call("erp_event_team_publish_preview_v1",event,day);
assert.equal(review.published,false);
assert.equal(review.slots.find(x=>x.station==="Robotics").remaining,2);
await call("erp_event_team_publish_reviewed_v1",event,day,review.revision,"Tester");
assert.equal((await read()).published,true);
await assert.rejects(save({...slot,label:"Changed",stations:[r,s]}),{code:"23514"});
const opportunity={role:"instructor",station:"Robotics",start:"09:00",end:"11:00"};
const list=m=>call("erp_event_team_portal_read_v1",m,day.slice(0,8)+"01");
const portal=(action,body,as=null)=>call("erp_event_team_portal_write_v1",event,day,action,JSON.stringify(body),as,as?null:"Tester");
for (const m of [member,secondMember]) {
 await portal("apply",opportunity,m);
 await portal("accept",{requestId:(await list(m)).applications[0].id});
}
assert.equal((await call("erp_event_staffing_readiness_v1",event)).slots.find(x=>x.station==="Robotics").confirmed,2);
await portal("unpublish",{});
await assert.rejects(save({...slot,stations:[{...r,counts:{instructor:1}},s]}),{code:"23514"});
await assert.rejects(save({...slot,end:"11:15",stations:[r,s]}),{code:"23514"});
await assert.rejects(remove(slot),{code:"23514"});
await save({...slot,stations:[{...r,counts:{instructor:3}}]}); // Increase headcount; removing unassigned Science is safe.
[slot]=(await read()).slots;
assert.equal(slot.stations[0].counts.instructor,3);
assert.equal((await list(member)).applications[0].status,"accepted");
const empty=(await read(event,next)).slots[0];
await remove(empty,next);
assert.deepEqual((await read(event,next)).slots,[]);
assert.equal((await read()).slots.length,1);
for (const role of ["anon","authenticated"]) {
  await db.exec("set role "+role);
  await assert.rejects(read(),{code:"42501"});
  await assert.rejects(save(body),{code:"42501"});
  await assert.rejects(add(robotics,"Robotics"),{code:"42501"});
  await db.exec("reset role");
}
await db.exec("set role service_role");
assert.equal((await read()).slots.length,1);
await assert.rejects(db.query("select * from erp_event_agenda_slots"),{code:"42501"});
await db.close();
console.log("Event Agenda SQL passed: empty and populated slots, adoption, isolation, permissions, republish protection, joins, coverage, edit and removal guards.");
