import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const db = new PGlite();
const [event, other, a, b, c] = Array.from({ length: 5 }, randomUUID);
const read = name => readFileSync(new URL("../sql/" + name, import.meta.url), "utf8");
const call = async (fn,...args) => (await db.query(`select ${fn}(${args.map((_,i)=>"$"+(i+1)).join(",")}) as result`,args)).rows[0].result;

await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create table events(id uuid primary key,is_archived bool default false,status text,event_start_date timestamptz,event_end_date timestamptz,event_name text,venue_name text,governorate text,contact_email text);
create table event_team_members(id uuid primary key,is_active bool,role text not null default 'instructor' check(role in ('instructor','usher','organizer')),name text,email text);
create table event_team_public_accounts(id uuid primary key,member_id uuid references event_team_members(id),password_hash text);
insert into events values ('${event}',false,'submitted',current_date-2,current_date+6,'Demo','Lab','Cairo','office@example.test'),
('${other}',false,'submitted',current_date-2,current_date+6,'Unpublished','Other Lab','Cairo','office@example.test');
insert into event_team_members values ('${a}',true,'instructor','A','a@example.test'),('${b}',true,'usher','B','b@example.test'),('${c}',true,'organizer','C','c@example.test');`);
for (const name of [
  "2026-12-09-event-staffing-v1.sql", "2026-12-10-event-staffing-shift-coverage-v1.sql",
  "2026-12-13-event-team-member-portal.sql", "2026-12-14-event-team-event-roles.sql",
  "2026-12-16-event-team-publication-review.sql", "2026-12-16-event-team-publication-review.sql",
]) await db.exec(read(name));
const { day, past } = (await db.query("select (current_date+2)::text as day, (current_date-1)::text as past")).rows[0];
const month = day.slice(0,8)+"01";
const target = { role:"organizer", station:"Registration", start:"09:00", end:"13:00", needed:2 };
const full = { role:"usher", station:"Entrance", start:"10:00", end:"12:00", needed:1 };
const setTarget = (p, date=day, id=event) => call("erp_event_staffing_shifts_write_v1",id,date,"shift-target",JSON.stringify(p),"Reviewer");
const preview = (id=event,date=day) => call("erp_event_team_publish_preview_v1",id,date);
const publish = (revision,id=event,date=day) => call("erp_event_team_publish_reviewed_v1",id,date,revision,"Reviewer");
const write = (action,payload={},member=null) => call("erp_event_team_portal_write_v1",event,day,action,JSON.stringify(payload),member,member?null:"Reviewer");
const listing = member => call("erp_event_team_portal_read_v1",member,month);
await setTarget(target); await setTarget(full); await setTarget(target,day,other);
await db.query("insert into erp_event_staffing_shift_targets (event_id,duty_date,role,station,starts_at,ends_at,needed,updated_by) values ($1,$2,'usher','Past','09:00','12:00',2,'Reviewer')",[event,past]);
await call("erp_event_staffing_write_v1",event,day,"assign",JSON.stringify({...full,memberId:a}),"Reviewer");
assert.deepEqual((await preview(event,past)).slots,[]);
await assert.rejects(publish((await preview(event,past)).revision,event,past),{code:"23514"});
const first = await preview();
assert.equal(first.published,false);
assert.deepEqual(first.slots.map(({station,remaining})=>[station,remaining]),[["Registration",2]]);
assert.ok(!JSON.stringify(first).includes("@example.test"));
assert.deepEqual((await listing(a)).slots,[]);
await assert.rejects(publish(null),{code:"22023"});
await assert.rejects(publish(first.revision,other),{code:"23514"});
await call("erp_event_staffing_write_v1",event,day,"assign",JSON.stringify({...target,memberId:b}),"Reviewer");
await assert.rejects(publish(first.revision),{code:"23514"});
assert.deepEqual((await listing(a)).slots,[]);
const updated = await preview();
assert.equal(updated.slots[0].remaining,1);
assert.deepEqual(await publish(updated.revision),{saved:true});
assert.deepEqual(await publish(updated.revision),{saved:true,alreadyPublished:true});
const opened = (await listing(c)).slots.map(({role,station,start,end,remaining})=>({role,station,start,end,remaining}));
assert.deepEqual(opened,updated.slots);
assert.equal((await preview()).published,true);
await write("apply",target,c);
const request = (await listing(c)).applications[0];
assert.equal(request.status,"pending");
await write("unpublish");
assert.deepEqual((await listing(c)).slots,[]);
await write("accept",{requestId:request.id});
assert.equal((await listing(c)).applications[0].status,"accepted");
await db.query("update events set status='cancelled' where id=$1",[event]);
assert.equal(await preview(),null);
await assert.rejects(publish(updated.revision),{code:"23514"});
for (const role of ["anon","authenticated"]) {
  await db.exec("set role "+role);
  await assert.rejects(preview(),{code:"42501"});
  await assert.rejects(publish(updated.revision),{code:"42501"});
  await assert.rejects(db.query("select * from erp_event_team_publishable_slots_v1"),{code:"42501"});
  await db.exec("reset role");
}
await db.exec("set role service_role");
assert.equal((await preview(other)).slots.length,1);
await db.close();
console.log("Publication review SQL passed: no side effects on preview, private permissions, capacity parity, stale confirmation, isolation, join/approval and unpublish.");
