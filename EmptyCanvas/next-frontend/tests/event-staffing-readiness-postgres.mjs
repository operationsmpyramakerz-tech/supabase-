import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eventStaffingReadiness } from "../lib/event-staffing-readiness.mjs";
const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const db = new PGlite();
const [event, other, a, b, c] = Array.from({ length: 5 }, randomUUID);
const sql = name => readFileSync(new URL("../sql/" + name, import.meta.url), "utf8");
const read = id => db.query("select public.erp_event_staffing_readiness_v1($1) as summary", [id]).then(result => result.rows[0].summary);
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  create table events(id uuid primary key,is_archived bool default false,status text,event_start_date timestamptz,event_end_date timestamptz,event_name text,venue_name text,governorate text);
  create table event_team_members(id uuid primary key,is_active bool,role text,name text,email text);
  insert into events values ('${event}',false,'submitted','2026-12-16 07:00Z','2026-12-18 13:00Z','A','Lab','Cairo'),
    ('${other}',false,'in_progress','2026-12-16 07:00Z',null,'B','Lab','Cairo');
  insert into event_team_members select id::uuid,true,'instructor','Synthetic Person',null
  from unnest(array['${a}','${b}','${c}']) t(id);`);
await db.exec(sql("2026-12-09-event-staffing-v1.sql"));
await db.exec(sql("2026-12-10-event-staffing-shift-coverage-v1.sql"));
const migration = sql("2026-12-16-event-staffing-readiness.sql");
await db.exec(migration);
await db.exec(migration);
await db.exec(`
  insert into erp_event_staffing_shift_targets(event_id,duty_date,role,station,starts_at,ends_at,needed,updated_by) values
    ('${event}','2026-12-16','instructor','Robotics','09:00','12:00',2,'qa'),
    ('${event}','2026-12-16','instructor','Robotics','13:00','15:00',1,'qa'),
    ('${event}','2026-12-18','usher','','09:00','12:00',1,'qa'),
    ('${event}','2026-12-19','instructor','Not part of the event','09:00','12:00',100,'qa'),
    ('${other}','2026-12-16','instructor','Robotics','09:00','12:00',1,'qa');
  insert into erp_event_staffing_assignments(event_id,duty_date,member_id,role,member_name,station,starts_at,ends_at,response,updated_by)
    values ('${event}','2026-12-16','${a}','instructor','Person A',' robotics ','09:00','12:00','confirmed','qa'),
      ('${event}','2026-12-16','${a}','instructor','Person A','Robotics','09:00','12:00','confirmed','qa'),
      ('${event}','2026-12-16','${b}','instructor','Person B','Robotics','09:00','12:00','pending','qa'),
      ('${event}','2026-12-16','${c}','instructor','Person C','Robotics','09:00','12:00','declined','qa'),
      ('${event}','2026-12-16','${b}','instructor','Person B','Robotics','13:00','15:00','confirmed','qa'),
      ('${event}','2026-12-16','${c}','instructor','Person C','Robotics','13:00','15:00','confirmed','qa'),
      ('${event}','2026-12-18','${a}','usher','Person A','','09:00','12:01','confirmed','qa'),
      ('${other}','2026-12-16','${c}','instructor','Person C','Robotics','09:00','12:00','confirmed','qa');`);
for (const role of ["anon","authenticated"]) {
  await db.exec("set role " + role);
  await assert.rejects(read(event),{code:"42501"});
  await db.exec("reset role");
}
await db.exec("set role service_role; set timezone = 'Pacific/Honolulu';");
const data = await read(event);
assert.deepEqual(data.slots.map(({ confirmed }) => confirmed), [1, 2, 0]);
assert.equal(data.slots.length, 3);
assert.equal(data.from, "2026-12-16");
assert.equal(data.to, "2026-12-18");
assert.ok(!/Person|member_id|email/.test(JSON.stringify(data)));
assert.deepEqual((await read(other)).slots.map(slot => slot.confirmed), [1]);
assert.equal(await read(randomUUID()), null);
await assert.rejects(db.query("select * from erp_event_staffing_shift_targets"), { code:"42501" });
const summary = eventStaffingReadiness(data);
assert.deepEqual([summary.covered, summary.missing, summary.required, summary.plannedDays, summary.dayCount], [2,2,4,2,3]);
assert.deepEqual(summary.timeline[1], { from:"2026-12-17",to:"2026-12-17",unplanned:true,count:1 });
await db.close();
console.log("Readiness SQL passed: isolated events, read permissions, UTC range, shift matching, distinct confirmations and no roster exposure.");
