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
 "2026-12-16-event-agenda.sql","2026-12-16-event-day-invitations.sql","2026-12-25-event-staffing-role-costs.sql",
 "2026-12-30-event-station-members.sql","2026-12-30-event-station-members.sql",
])await db.exec(sql(name));
const call=async(fn,...args)=>(await db.query(`select ${fn}(${args.map((_,i)=>"$"+(i+1)).join(",")}) as result`,args)).rows[0].result;
const {day,next}=(await db.query("select (current_date+2)::text as day,(current_date+3)::text as next")).rows[0];
const add=(componentId,title,workingCost=50)=>call("erp_event_add_unscheduled_station_v1",event,JSON.stringify({componentId,title,quantity:1,workingCost}),"Tester");
const read=(p=event,d=day)=>call("erp_event_agenda_read_v1",p,d);
const save=(body,d=day,p=event)=>call("erp_event_agenda_write_v1",p,d,"save",JSON.stringify(body),"Tester");
const remove=(body,d=day)=>call("erp_event_agenda_write_v1",event,d,"delete",JSON.stringify(body),"Tester");
const shifts=()=>call("erp_event_staffing_shifts_read_v1",event,day);
const manual=(body,d=day)=>call("erp_event_staffing_shifts_write_v1",event,d,"shift-target",JSON.stringify(body),"Tester");
const [pending,declined,inactive]=Array.from({length:3},randomUUID);
await db.query("insert into event_team_members(id,is_active,name,email) values ($1,true,'Pending','p@example.test'),($2,true,'Declined','d@example.test'),($3,false,'Inactive','i@example.test')",[pending,declined,inactive]);
await add(robotics,"Robotics");await add(science,"Science");
const invite=async(id,name,email,reply,role,label,date=day)=>db.query(
 "insert into erp_event_day_invites(event_id,duty_date,member_id,recipient_name,email,token_hash,delivery,reply,sent_by,role_key,role_label) values($1,$2,$3,$4,$5,$6,'sent',$7,'test',$8,$9)",
 [event,date,id,name,email,randomUUID().replaceAll("-","").repeat(2),reply,role,label]);
await invite(member,"Accepted Staff","member@example.test","accepted","instructor","Instructors");
await invite(secondMember,"Accepted Custom","second@example.test","accepted",null,null);
await invite(pending,"Pending","p@example.test","pending","instructor","Instructors");
await invite(declined,"Declined","d@example.test","declined","usher","Ushers");
await invite(inactive,"Inactive","i@example.test","accepted","organizer","Organizers");
const members=(d=day,e=event)=>call("erp_event_station_members_read_v1",e,d);
const assign=(component,ids,expected=[],d=day,e=event)=>call("erp_event_station_members_write_v1",e,d,component,ids,expected,"Tester");
assert.deepEqual((await members()).candidates.map(x=>x.memberId).sort(),[member,secondMember].sort());
for(const id of [pending,declined,inactive,randomUUID()]) await assert.rejects(assign(robotics,[id]),{code:"23514"});
await assert.rejects(assign(randomUUID(),[member]),{code:"22023"});
await assert.rejects(assign(robotics,[member,member]),{code:"22023"});
await assert.rejects(assign(robotics,[member],[],next),{code:"23514"});
assert.equal((await assign(robotics,[member])).assignments[0].roleLabel,"Instructors");assert.equal((await members()).assignments[0].roleLabel,"Instructors");
await assert.rejects(assign(science,[member]),{code:"23514"});
await assert.rejects(assign(robotics,[secondMember],[]),{code:"23P01"});
await assert.rejects(assign(robotics,[pending],[member]),{code:"23514"});
assert.equal((await members()).assignments[0].memberId,member);
await assign(science,[secondMember]);assert.equal((await members()).assignments.length,2);
await assign(robotics,[],[member]);await assign(science,[secondMember,member],[secondMember]);
assert.equal((await members()).assignments.length,2);
assert.equal((await members(next)).assignments.length,0);assert.equal((await members(day,other)).candidates.length,0);
await db.query("update event_team_members set is_active=false where id=$1",[member]);
await assign(science,[member,secondMember],[member,secondMember]);
await assign(science,[secondMember],[member,secondMember]);
const agendaV2=(body,action="save")=>call("erp_event_agenda_write_v2",event,day,action,JSON.stringify(body),"Tester");
await agendaV2({start:"09:00",end:"10:00",label:"Welcome"});
assert.equal((await shifts()).targets.length,0);
await assert.rejects(agendaV2({start:"09:30",end:"10:30",label:"Overlap"}),{code:"23P01"});
await assert.rejects(agendaV2({start:"11:00",end:"12:00",stations:[]}),{code:"22023"});
await save({start:"11:00",end:"12:00",label:"Original",stations:[{componentId:robotics,counts:{instructor:1}}]});
const old=(await read()).slots.find(x=>x.label==="Original");
await db.query("insert into erp_event_staffing_assignments(event_id,duty_date,member_id,role,member_name,station,starts_at,ends_at,response,attendance,updated_by) values($1,$2,$3,'instructor','Legacy Staff','Robotics','11:00','12:00','confirmed','present','test')",[event,day,member]);
const historic=(await db.query("select * from erp_event_staffing_assignments where event_id=$1",[event])).rows;
assert.equal((await shifts()).targets[0].agenda_slot_id,old.id);
await assert.rejects(agendaV2({id:old.id,revision:randomUUID(),start:"12:00",end:"13:00",label:"Changed"}),{code:"23P01"});
assert.equal((await shifts()).targets[0].agenda_slot_id,old.id);
await agendaV2({id:old.id,revision:old.revision,start:"12:00",end:"13:00",label:"Changed"});
const after=(await shifts()).targets[0];assert.equal(after.agenda_slot_id,null);assert.equal(after.needed,1);assert.equal(after.starts_at,"11:00:00");
let updated=(await read()).slots.find(x=>x.id===old.id);
await agendaV2({id:old.id,revision:updated.revision},"delete");
assert.equal((await shifts()).targets.length,1);assert.equal((await members()).assignments.length,1);assert.deepEqual((await db.query("select * from erp_event_staffing_assignments where event_id=$1",[event])).rows,historic);
await db.query("update events set status='cancelled' where id=$1",[event]);
await assert.rejects(assign(science,[],[secondMember]),{code:"23514"});
await db.exec("set role anon");
await assert.rejects(members(),{code:"42501"});await assert.rejects(db.query("select * from erp_event_station_members"),{code:"42501"});
await db.exec("reset role;set role service_role");assert.equal((await members()).assignments.length,1);
await db.exec("reset role");await db.close();
console.log("PASS: accepted active membership, isolated day/event, duplicates, atomic/stale writes, role snapshot, legacy slot preservation, no anonymous access");
