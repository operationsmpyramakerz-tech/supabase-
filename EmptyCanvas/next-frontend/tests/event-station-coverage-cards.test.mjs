import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coverageForDay, groupStationShifts, summarizeCoverage, dayGeneralTeamCoverage } from "../lib/event-staffing-shifts.mjs";

const roles = ["instructor", "usher", "organizer"];
const shift = (role, station, starts_at, ends_at) => ({ role, station, starts_at, ends_at });
const morning = shift("instructor", "Robotics", "09:00:00", "12:00:00");
const afternoon = shift("instructor", "Robotics", "13:00", "16:00");
const entrance = shift("usher", "", "09:00", "12:00");
const row = (slot, member_id, response = "confirmed") => ({ ...slot, member_id, response });

test("coverage counts distinct confirmed people per shift and role, not pending or declined", () => {
  const slots = coverageForDay([{ ...morning, needed: 3 }, { ...afternoon, needed: 1 }, { ...entrance, needed: 1 }], [
    row({ ...morning, station: " robotics ", starts_at: "09:00" }, "a"),
    row(morning, "a"), row(morning, "b"), row(morning, "c", "pending"), row(morning, "d", "declined"),
    row(afternoon, "a"), row(afternoon, "e"), row(entrance, "f", "pending"), row({ ...entrance, station: "Not a target" }, "z"),
  ], roles);
  const groups = groupStationShifts(slots);
  assert.deepEqual([...groups.keys()], ["robotics", ""]);
  assert.deepEqual(groups.get("robotics").shifts.map(s => [s.start, s.roles[0].confirmed, s.roles[0].missing]), [
    ["09:00", 2, 1], ["13:00", 2, 0],
  ]);
  assert.deepEqual(summarizeCoverage(slots), { required: 5, covered: 3, missing: 2 });
  assert.ok(slots.every(slot => !("rows" in slot) && !("member_id" in slot)));
});

test("group equal times for different roles without merging their numbers", () => {
  const out = coverageForDay([{ ...morning, needed: 1 }, { ...morning, role: "organizer", needed: 2 }], [row(morning, "a")], roles);
  assert.deepEqual(groupStationShifts(out).get("robotics").shifts[0].roles.map(slot => [slot.role, slot.required, slot.confirmed]), [
    ["instructor", 1, 1], ["organizer", 2, 0],
  ]);
});

test("calendar detail suppresses white navigation paint only while its own footer is visible", () => {
  const css = readFileSync(new URL("../public/css/events.css", import.meta.url), "utf8");
  assert.match(css, /body\.ops-small-window-open:has\(> \.event-detail-overlay--sheet\)::after\s*\{\s*content:\s*none !important/);
});

test("compact staffing read sits after staffing gates and within the event date check", () => {
  const js = readFileSync(new URL("../app/api/events/[id]/staffing/route.js", import.meta.url), "utf8");
  const endpoint = js.indexOf('search.get("coverage")');
  for (const check of ['"events.calendar.view", "events.team.view"', 'day < from || day > to']) {
    assert.ok(js.indexOf(check) >= 0 && js.indexOf(check) < endpoint);
  }
});

test("General Team keeps legacy coverage by role without counting station positions or surplus", () => {
  const morningDesk = { ...entrance, needed: 1 };
  const afternoonDesk = { ...entrance, starts_at: "13:00", ends_at: "16:00", needed: 2 };
  const organizer = { ...entrance, role: "organizer", needed: 1 };
  const slots = coverageForDay([morningDesk, afternoonDesk, organizer, { ...morning, needed: 2 }], [
    row(morningDesk, "a"), row(morningDesk, "b"), row(afternoonDesk, "c", "pending"),
    row(organizer, "d"), row(morning, "e"),
  ], roles);
  const before = JSON.stringify(slots);
  assert.deepEqual(dayGeneralTeamCoverage(slots), [
    { role: "usher", required: 3, confirmed: 1 },
    { role: "organizer", required: 1, confirmed: 1 },
  ]);
  assert.equal(JSON.stringify(slots), before);
  assert.deepEqual(dayGeneralTeamCoverage(slots.filter(slot => slot.station)), []);
});

test("Stations no longer creates general shifts; Staffing renders the legacy totals separately", () => {
  const read = name => readFileSync(new URL(`../components/events/${name}.jsx`, import.meta.url), "utf8");
  const detail = read("EventsDialogs");
  assert.doesNotMatch(detail, /title="General Team"/);
  assert.match(detail, /showGeneralTeam=\{showCoverage\}/);
  assert.doesNotMatch(read("EventStationPlanner"), /general-team-plan|General Team|Shift start/);
  assert.match(read("EventStaffingPanel"), /dayGeneralTeamCoverage[\s\S]*?aria-label="General Team"/);
});
