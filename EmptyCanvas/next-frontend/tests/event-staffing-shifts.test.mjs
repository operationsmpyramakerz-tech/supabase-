import test from "node:test";
import assert from "node:assert/strict";
import { coverageShifts, shiftTime } from "../lib/event-staffing-shifts.mjs";
const target = { role:"instructor",station:"Robotics",starts_at:"09:00:00",ends_at:"13:00:00",needed:2 };
const row = (member_id,response,details={}) => ({ ...target,member_id,response,...details });

test("pending and declines never fill the target, and same station names normalize", () => {
  const [shift] = coverageShifts([target],[row("a","confirmed",{station:" robotics "}),row("b","pending"),
    row("c","declined"),row("a","confirmed")],"instructor");
  assert.deepEqual([shift.required,shift.confirmed,shift.pending,shift.missing],[2,1,1,1]);
  assert.equal(shift.station,"Robotics");
});
test("same role/day totals cannot mask an empty station or a second shift", () => {
  const other = { ...target,station:"Electronics",needed:1 };
  const later = { ...target,starts_at:"13:00:00",ends_at:"16:00:00",needed:1 };
  const shifts = coverageShifts([target,other,later],[row("a","confirmed"),row("b","confirmed"),
    row("c","confirmed"),row("x","confirmed",{role:"usher",station:"Electronics"})],"instructor");
  assert.deepEqual(shifts.map(s=>[s.station,s.start,s.confirmed,s.missing]),[
    ["Electronics","09:00",0,1],["Robotics","09:00",3,0],["Robotics","13:00",0,1],
  ]);
});
test("legacy assignments remain visible without a target; real seconds stay distinct", () => {
  const [first, second] = coverageShifts([],[
    row("a","confirmed",{starts_at:"09:00:00.000"}),row("b","confirmed",{starts_at:"09:00:01"}),
  ],"instructor");
  assert.equal(first.required,0);
  assert.notEqual(first.key,second.key);
  assert.equal(shiftTime("09:00:00.0010"),"09:00:00.001");
});
