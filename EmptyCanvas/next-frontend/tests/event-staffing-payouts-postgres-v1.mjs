const { PGlite }=await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
import assert from "node:assert/strict";
import fs from "node:fs";
import {randomUUID} from "node:crypto";
import {paymentSheetRows} from "../lib/event-staffing-payouts.mjs";
const db=new PGlite();
const [event,other]=Array.from({length:2},randomUUID);
const names=["present","late","absent","excused","unrecorded","pending","zero","future"];
const ids=Object.fromEntries(names.map(name=>[name,randomUUID()]));
const [dates]= (await db.query("select (current_date-1)::text as day,(current_date+2)::text as future")).rows;
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create table events(id uuid primary key,is_archived bool default false,status text,event_start_date timestamptz,event_end_date timestamptz);
create table event_team_members(id uuid primary key,is_active bool,role text,name text);
insert into events values ('${event}',false,'in_progress','${dates.day}','${dates.future}'),('${other}',false,'in_progress','${dates.day}','${dates.future}');
insert into event_team_members values ${names.map(n=>`('${ids[n]}',true,'instructor','${n}')`).join(",")};`);
function sql(name){return fs.readFileSync(new URL("../sql/"+name,import.meta.url),"utf8")}
await db.exec(sql("2026-12-09-event-staffing-v1.sql"));
const migrate=sql("2026-12-10-event-staffing-payouts-v1.sql");
await db.exec(migrate);await db.exec(migrate);
async function old(act,payload,day=dates.day) {
 return db.query("select erp_event_staffing_write_v1($1,$2,$3,$4,'fixture')",[event,day,act,JSON.stringify(payload)]);
}
for(const name of names) {
 const day=name==="future"?dates.future:dates.day;
 await old("assign",{role:"instructor",memberId:ids[name],station:"Robotics",start:"09:00",end:"13:00"},day);
 const a=(await db.query("select id from erp_event_staffing_assignments where member_id=$1",[ids[name]])).rows[0].id;
 ids[name]=a;
 if(name==="pending" || name==="future") continue;
 await old("response",{assignmentId:a,value:"confirmed",expectedResponse:"pending"});
 if(name!=="unrecorded")await old("attendance",{assignmentId:a,value:name==="zero"?"present":name,expectedResponse:"confirmed",expectedAttendance:null});
}
const write=(action,payload,e=event,day=dates.day)=>db.query(
 "select erp_event_staffing_payout_write_v1($1,$2,$3,$4,'fixture')",[e,day,action,JSON.stringify(payload)]);
const read=async (e=event)=>(await db.query("select erp_event_staffing_payout_read_v1($1,$2) as rows",[e,dates.day])).rows[0].rows;
const cents=55050;
const review=name=>({id:ids[name],expectedAmount:name==="zero"?0:cents});
for(const name of names) await write("rate",{id:ids[name],expectedAmount:null,amount:name==="zero"?0:cents},event,name==="future"?dates.future:dates.day);
assert.deepEqual(await read(other),[]);
await assert.rejects(write("rate",{...review("present"),expectedAmount:null,amount:10}),{code:"23P01"});
await assert.rejects(write("mark-paid",review("present")),{code:"23514"});
await assert.rejects(write("approve-present",{rows:[review("present"),review("late")]}),{code:"23514"});
assert.equal((await read()).find(x=>x.name==="present").state,"draft");
for(const name of ["pending","absent","excused","unrecorded","zero"]) await assert.rejects(write("approve-present",{rows:[review(name)]}),{code:"23514"});
await assert.rejects(write("approve-present",{rows:[review("future")]},event,dates.future),{code:"23514"});
await assert.rejects(write("rate",{...review("present"),amount:1},other),{code:"P0002"});
await write("approve-present",{rows:[review("present")]});
await write("approve-late",review("late"));
assert.deepEqual(paymentSheetRows(await read()).map(x=>x.name),["late","present"]);
assert.deepEqual(paymentSheetRows(await read()).map(x=>x.name),["late","present"]); // Printing is read only.
await assert.rejects(write("rate",{...review("present"),amount:1}),{code:"23514"});
await old("attendance",{assignmentId:ids.present,expectedResponse:"confirmed",expectedAttendance:"present",value:"absent"});
assert.equal(paymentSheetRows(await read()).length,1);
await assert.rejects(write("mark-paid",review("present")),{code:"23514"});
await write("reopen",review("present"));
await write("mark-paid",review("late"));
const paid=(await read()).find(x=>x.name==="late");
assert.equal(paid.state,"paid");assert.ok(paid.paidAt);
assert.equal(paymentSheetRows(await read()).length,0);
await assert.rejects(write("mark-paid",review("late")),{code:"23514"});
await assert.rejects(write("reopen",review("late")),{code:"23514"});
await db.query("update events set is_archived=true where id=$1",[event]);
await assert.rejects(write("rate",{...review("pending"),amount:40}),{code:"23514"});
await db.exec("set role authenticated");
await assert.rejects(read(),{code:"42501"});
await assert.rejects(write("mark-paid",review("late")),{code:"42501"});
await db.exec("reset role; set role service_role");
await read();
await assert.rejects(db.query("select * from erp_event_staffing_payouts"),{code:"42501"});
await db.close();
console.log("Payout SQL passed: replay, date and event scope, eligibility, manual late review, atomic approvals, read-only printing, stale attendance, immutable paid and grants.");
