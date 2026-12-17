import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calendarMonthCells, calendarMonthDays, dateKey, localDay } from "../lib/event-calendar-dates.mjs";
import { eventTicketDates, eventTicketState } from "../lib/event-ticket.mjs";

const at = localDay("2026-12-16");
const make = (id, start, end, status = "submitted") => ({ id, eventStartDate: start, eventEndDate: end, status });
const bands = events => Object.fromEntries(calendarMonthCells(events, calendarMonthDays(at)).map(cell => [dateKey(cell.day), cell]));
test("only the exact same event joins adjacent calendar squares", () => {
  const one = make("A", "2026-12-18", "2026-12-19");
  const joined = bands([one]);
  assert.equal(joined["2026-12-18"].range, "start");
  assert.equal(joined["2026-12-19"].range, "end");
  assert.equal(joined["2026-12-18"].frame, "pending");
  const separate = bands([make("B", "2026-12-18"), make("C", "2026-12-19")]);
  assert.equal(separate["2026-12-18"].range, undefined);
  assert.equal(separate["2026-12-19"].range, undefined);
  const overlap = bands([one, make("D", "2026-12-19", null, "cancelled")]);
  assert.equal(overlap["2026-12-18"].range, undefined);
  assert.equal(overlap["2026-12-19"].range, undefined);
  assert.equal(overlap["2026-12-19"].frame, "pending-cancelled");
  assert.equal(bands([{ ...one, isArchived: true }])["2026-12-18"].count, 0);
});
test("calendar joins stop at the week boundary and resume naturally within the next row", () => {
  const cells = bands([make("A", "2026-12-18", "2026-12-22", "cancelled")]);
  assert.deepEqual([18,19,20,21,22].map(day => cells[`2026-12-${day}`].range), ["start","middle","end","start","end"]);
  assert.equal(cells["2026-12-21"].frame, "cancelled");
});
test("ticket colors distinguish completed from in-progress and cancelled", () => {
  assert.deepEqual(["cancelled","in_progress","completed","submitted"].map(s => eventTicketState(s).tone),
    ["red","yellow","green","yellow"]);
  assert.equal(eventTicketState("submitted").label, "Pending Confirmation");
  assert.equal(eventTicketState("confirmed").label, "Confirmed");
});
test("ticket uses actual dates and the Cairo start time, and does not invent a missing time", () => {
  assert.deepEqual(eventTicketDates(make("A", "2026-12-18T07:00:00Z", "2026-12-19T07:00:00Z")), {
    period: "Dec 2026", dates: "18–19", days: "Fri–Sat", time: "09:00", wide: false,
  });
  assert.equal(eventTicketDates(make("A", "2026-12-31", "2027-01-02")).dates, "31 Dec – 2 Jan");
  assert.equal(eventTicketDates(make("A", "2026-12-18")).time, "");
  assert.equal(eventTicketDates({}).dates, "TBD");
});
test("selected day is white, and the full-length tab rail is opt-in", () => {
  const read = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
  assert.match(read("public/css/events-month-calendar-v1.css"), /\.event-month-day\[aria-pressed="true"\] > \.event-month-number \{ background: #fff; color: #131313;/);
  assert.match(read("components/events/EventsCalendarClient.jsx"), /panelId="eventsAgendaRows" fill/);
  assert.match(read("components/orders/ConnectedOrderStatusTabs.jsx"), /fill = false/);
  assert.match(read("components/orders/ConnectedOrderStatusTabs.module.css"), /\.fill \.activeGroup \{ flex: 1 0 auto; \}/);
});
