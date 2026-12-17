import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calendarFrameForDay, localDay, isScheduledEvent } from "../lib/event-calendar-dates.mjs";
const file = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

test("date number uses yellow, green and red status frames with no visible legend", () => {
  const client = file("components/events/EventsCalendarClient.jsx");
  const css = file("public/css/events-month-calendar-v1.css");
  assert.match(client, /calendarMonthCells\(events, calendarMonthDays\(selectedDate\)\)/);
  assert.match(client, /className="event-month-number" data-event-frame=\{frame\}/);
  assert.match(client, /states.map\(eventConfirmationLabel\)/);
  assert.doesNotMatch(client, /event-month-legend|agenda-legend|event-month-dots|agenda-dot--/);
  for (const status of ["pending", "confirmed", "cancelled", "confirmed-pending", "confirmed-cancelled", "pending-cancelled", "confirmed-pending-cancelled"]) {
    assert.match(css, new RegExp(`data-event-frame="${status}"`));
  }
  assert.match(css, /--event-frame-pending: #bc9100/);
  assert.match(css, /--event-frame-cancelled: #ce303b/);
  assert.match(css, /aria-pressed="true"\] > \.event-month-number\[data-event-frame\]::after \{ inset: -2px/);
});
test("cancelled ranges appear even though they are excluded from upcoming, and archived stays hidden", () => {
  const event = (status, extra = {}) => ({ status, eventStartDate:"2026-11-23",eventEndDate:"2026-11-24",...extra });
  const day = localDay("2026-11-24");
  const cancelled = event("cancelled");
  assert.equal(isScheduledEvent(cancelled),false);
  assert.deepEqual(calendarFrameForDay([cancelled],day), { count:1,states:["cancelled"],frame:"cancelled" });
  assert.equal(calendarFrameForDay([event("submitted")],day).frame,"pending");
  assert.equal(calendarFrameForDay([event("completed")],day).frame,"confirmed");
  assert.deepEqual(calendarFrameForDay([cancelled,event("completed"),event("submitted"),event("confirmed",{isArchived:true})],day),
    { count:3,states:["confirmed","pending","cancelled"],frame:"confirmed-pending-cancelled" });
  assert.equal(calendarFrameForDay([cancelled],localDay("2026-11-25")).frame,undefined);
});

test("the date-jump button keeps its original action and uses a multicolor calendar", () => {
  const picker = file("components/events/EventDateJump.jsx");
  assert.match(picker, /aria-label="Go to date"[^>]+onClick=\{open\}[\s\S]*?event-month-agenda-art/);
  assert.match(picker, /fill="#ed4945"/);
  assert.match(picker, /stroke="#7c818c"/);
  assert.match(picker, /onJump\(target\)/);
});
