import test from "node:test";
import assert from "node:assert/strict";
import { calendarDate, calendarMonthDays, dateKey, daysInCalendarMonth, eventOnDate, hasEventsNextMonth, localDay, shiftCalendarMonth } from "../lib/event-calendar-dates.mjs";

const day = localDay;
const list = value => calendarMonthDays(day(value)).map(dateKey);
test("full Monday-to-Sunday grids include all dates, with 4, 5, or 6 rows", () => {
  assert.equal(list("2027-02-23").length, 28);
  assert.equal(list("2026-12-09").length, 35);
  assert.equal(list("2026-12-09")[0], "2026-11-30");
  assert.equal(list("2026-12-09").at(-1), "2027-01-03");
  assert.equal(list("2026-08-09").length, 42);
  assert.equal(list("2026-08-09").at(-1), "2026-09-06");
  assert.equal(list("2027-03-01")[14], "2027-03-15");
});
test("month arrows clamp dates, cross years, and respect supported year limits", () => {
  assert.equal(dateKey(shiftCalendarMonth(day("2028-01-31"), 1)), "2028-02-29");
  assert.equal(dateKey(shiftCalendarMonth(day("2027-03-31"), -1)), "2027-02-28");
  assert.equal(dateKey(shiftCalendarMonth(day("2026-12-09"), 1)), "2027-01-09");
  assert.equal(shiftCalendarMonth(day("1900-01-01"), -1), null);
  assert.equal(shiftCalendarMonth(day("9999-12-01"), 1), null);
});
test("date picker inputs accept real dates only, including century leap-year rules", () => {
  assert.equal(daysInCalendarMonth(1900, 2), 28);
  assert.equal(daysInCalendarMonth(2000, 2), 29);
  assert.equal(calendarDate(2027, 2, 29), null);
  assert.equal(calendarDate(2027, 13, 1), null);
  assert.equal(calendarDate(1800, 2, 1), null);
  assert.equal(calendarDate(2027, 3, 0), null);
  assert.equal(dateKey(calendarDate(2027, 3, 24)), "2027-03-24");
});
test("next-month hint covers multi-day overlap and ignores archived and cancelled events", () => {
  const event = { eventStartDate: "2026-12-29", eventEndDate: "2027-01-03", status: "in_progress" };
  assert.equal(eventOnDate(event, day("2027-01-03")), true);
  assert.equal(eventOnDate(event, day("2027-01-04")), false);
  assert.equal(hasEventsNextMonth(day("2026-12-31"), [event]), true);
  assert.equal(hasEventsNextMonth(day("2026-12-31"), [{...event, isArchived:true}, {...event, status:"cancelled"}]), false);
  assert.equal(hasEventsNextMonth(day("2027-01-01"), [event]), false);
});
