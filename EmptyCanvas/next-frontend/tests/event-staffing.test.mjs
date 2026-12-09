import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { staffingCoverage, validStaffingDay } from "../lib/event-staffing.mjs";
const read = file => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
test("coverage counts distinct confirmed staff and never includes declined or pending responses", () => {
  const a = (member_id,response,role="usher")=>({member_id,response,role});
  assert.deepEqual(staffingCoverage([a("1","confirmed"),a("1","confirmed"),a("2","pending"),a("3","declined"),a("4","confirmed","instructor")],"usher",3),{confirmed:1,pending:1,missing:2});
});
test("a date must exist on the Gregorian calendar", () => {
  assert.equal(validStaffingDay("2028-02-29"), true);
  assert.equal(validStaffingDay("2027-02-29"), false);
  assert.equal(validStaffingDay("2026-13-01"), false);
  assert.equal(validStaffingDay("2026-12-9"), false);
});
test("staffing is wired into Calendar detail only, behind endpoint and mutation permissions", () => {
  const route=read("app/api/events/[id]/staffing/route.js");
  const details=read("components/events/EventsDialogs.jsx");
  assert.match(details,/showStaffing = calendarMode && canViewStaffing/);
  assert.match(details,/tab === "staffing" \? <EventStaffingPanel event=\{event\}/);
  assert.match(route, /"events.calendar.view", "events.team.view"/);
  assert.match(route, /directPageMutationAccess\(gate.account, PAGES\) === true/);
  assert.match(route, /"events.team.attendance_manage"/);
  assert.match(route, /select: "id,name,role,governorate,station"/);
  assert.doesNotMatch(route, /nationalId|instapay|idPhotoUrl/);
});
