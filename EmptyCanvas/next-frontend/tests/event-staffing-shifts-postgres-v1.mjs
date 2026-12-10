const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
const db=new PGlite();
const [event,other,a,b,c,d,usher]=Array.from({length:7},randomUUID);
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create table events(id uuid primary key,is_archived bool default false,status text,event_start_date timestamptz,event_end_date timestamptz,event_name text,venue_name text,governorate text);
create table event_team_members(id uuid primary key,is_active bool,role text,name text,email text);
insert into events values ('${event}',false,'submitted',now()+interval '2 days',now()+interval '5 days','A','Lab','Cairo'),
('${other}',false,'submitted',now()+interval '2 days',now()+interval '5 days','B','Lab','Cairo');
insert into event_team_members select id::uuid,true,role,id,id || '@example.test' from
 (values ('${a}','instructor'),('${b}','instructor'),('${c}','instructor'),('${d}','instructor'),('${usher}','usher')) t(id,role);`);
const readFile=(name)=>fs.readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
await db.exec(readFile("2026-12-09-event-staffing-v1.sql"));
await db.exec(readFile("2026-12-10-event-staffing-invites-v1.sql"));
const upgrade=readFile("2026-12-10-event-staffing-shift-coverage-v1.sql");
await db.exec(upgrade); await db.exec(upgrade);
const day=(await db.query("select (current_date+3)::text as day")).rows[0].day;
const write=(p_action,p_payload,e=event,p_date=day,old=false)=>db.query(
 "select "+(old?"erp_event_staffing_write_v1":"erp_event_staffing_shifts_write_v1")+"($1,$2,$3,$4,$5)",
 [e,p_date,p_action,JSON.stringify(p_payload),"tester"]);
const read=async (e=event,p_date=day)=>(await db.query("select erp_event_staffing_shifts_read_v1($1,$2) as data",[e,p_date])).rows[0].data;
const role="instructor", station="Robotics", start="09:00", end="13:00";
const target={role,station,start,end,needed:2};
await write("shift-target",target);
await write("shift-target",{...target,station:" robotics ",needed:3});
await write("shift-target",{...target,station:"Electronics",needed:1});
await write("shift-target",{...target,start:"13:00",end:"16:00"});
assert.deepEqual((await read()).targets.map(x=>[x.station,x.starts_at,x.needed]),[
 ["Electronics","09:00:00",1],["Robotics","09:00:00",3],["Robotics","13:00:00",2],
]);
assert.deepEqual(await read(other),{targets:[],replacements:[]});
await assert.rejects(write("shift-target",{...target,station:""}),{code:"22023"});
await assert.rejects(write("shift-target",{...target,needed:101}),{code:"22023"});
await assert.rejects(write("shift-target",{...target,end:start}),{code:"22023"});
await assert.rejects(write("shift-target",target,event,"2000-01-01"),{code:"22023"});
await write("assign",{role,station,start,end,memberId:a},event,day,true);
await write("assign",{role,station,start:"10:00",end:"11:00",memberId:b},other,day,true);
const id=(await db.query("select id from erp_event_staffing_assignments where member_id=$1",[a])).rows[0].id;
await assert.rejects(write("shift-replace",{declinedId:id,memberId:c}),{code:"23514"});
await write("response",{assignmentId:id,value:"declined",expectedResponse:"pending"},event,day,true);
await assert.rejects(write("shift-replace",{declinedId:id,memberId:c},other),{code:"P0002"});
await assert.rejects(write("shift-replace",{declinedId:id,memberId:a}),{code:"22023"});
await assert.rejects(write("shift-replace",{declinedId:id,memberId:usher}),{code:"22023"});
await assert.rejects(write("shift-replace",{declinedId:id,memberId:b}),{code:"23P01"});
await write("shift-replace",{declinedId:id,memberId:c,role:"usher",station:"Not the shift",start:"17:00",end:"18:00"});
const replacement=(await db.query("select * from erp_event_staffing_assignments where replaces_assignment_id=$1",[id])).rows[0];
assert.deepEqual([replacement.member_id,replacement.station,replacement.starts_at,replacement.ends_at,replacement.response],[c,station,"09:00:00","13:00:00","pending"]);
assert.deepEqual((await read()).replacements,[id]);
await assert.rejects(write("shift-replace",{declinedId:id,memberId:d}),{code:"23P01"});
const key="1".repeat(64);
const review=await db.query("select erp_event_staffing_invite_manage_v1($1,$2,$3,'issue',$4,$5,'tester') as result",
 [event,day,replacement.id,c+"@example.test",key]);
assert.equal(review.rows[0].result.station,station);
const reply=await db.query("select erp_event_staffing_invite_reply_v1($1,'confirmed') as result",[key]);
assert.equal(reply.rows[0].result.response,"confirmed");
await write("shift-target",{...target,needed:0});
assert.equal((await read()).targets.length,2);
assert.equal((await db.query("select count(*)::int as n from erp_event_staffing_assignments where event_id=$1",[event])).rows[0].n,2);
await db.query("update events set is_archived=true where id=$1",[event]);
await assert.rejects(write("shift-target",target),{code:"23514"});
assert.equal((await read()).targets.length,2);
await db.exec("set role authenticated");
await assert.rejects(read(),{code:"42501"});
await assert.rejects(write("shift-target",target),{code:"42501"});
await db.exec("reset role; set role service_role");
assert.equal((await read()).targets.length,2);
await assert.rejects(db.query("select * from erp_event_staffing_shift_targets"),{code:"42501"});
await db.close();
console.log("Shift SQL passed: replay, scope, roles, normalized keys, target removal, locked replacement, cross-event conflict and unchanged email acceptance.");
