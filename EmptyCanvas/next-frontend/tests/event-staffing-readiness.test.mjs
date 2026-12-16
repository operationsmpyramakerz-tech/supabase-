import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { eventStaffingReadiness } from "../lib/event-staffing-readiness.mjs";

const day = (number) => `2026-12-${number}`;
const slot = (when, station, role, required, confirmed) => ({ day: day(when), station, role, required, confirmed });

test("multi-day readiness holds separate missing slots and never averages away shortages", () => {
  const { timeline, ...total } = eventStaffingReadiness({ from: day(15), to: day(19), slots: [
    slot(19, "Robotics", "organizer", 2, 1),
    slot(16, "Robotics", "instructor", 2, 5),
    slot(16, " robotics ", "instructor", 3, 1),
    slot(16, "", "usher", 2, 1),
    slot(17, "Math", "instructor", 2, 2),
    slot(20, "Outside", "instructor", 3, 0),
  ] });
  assert.deepEqual(total, { required: 11, covered: 7, missing: 4, dayCount: 5, plannedDays: 3 });
  assert.deepEqual(timeline.map(entry => entry.day || [entry.from, entry.to]), [[day(15), day(15)], day(16), day(17), [day(18), day(18)], day(19)]);
  assert.deepEqual(timeline[1].stations.map(({ name, missing }) => [name, missing]), [["Robotics",2], ["",1]]);
  assert.deepEqual(timeline[1].stations[0].roles, [{ role:"instructor", required:5, covered:3, missing:2 }]);
});

test("empty and multi-week unplanned dates are grouped, not implied to be covered", () => {
  const summary = eventStaffingReadiness({ from: "2027-02-27", to: "2027-03-03" });
  assert.equal(summary.plannedDays, 0);
  assert.deepEqual(summary.timeline, [{ unplanned:true, from:"2027-02-27", to:"2027-03-03", count:5 }]);
  assert.equal(eventStaffingReadiness({ from: "2027-02-30", to: "2027-03-03" }), null);
});

test("whole-event coverage sits behind both staffing and scoped request access", () => {
  const src = readFileSync(new URL("../app/api/events/[id]/staffing/route.js", import.meta.url), "utf8");
  const rpc = src.indexOf('rpc("erp_event_staffing_readiness_v1"');
  for (const gate of ['"events.calendar.view", "events.team.view"', 'featureGate(requests, "events.requests.view")', 'assertEventRequestScope(requests.account, "events.requests.view", event)']) {
    assert.ok(src.indexOf(gate) >= 0 && src.indexOf(gate) < rpc);
  }
});
