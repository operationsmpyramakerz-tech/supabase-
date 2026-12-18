import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calendarMonthCells, calendarWeekDays, dateKey, eventOverlapsDays, localDay, monthlyPickerDays, shiftCalendarWeek } from "../lib/event-calendar-dates.mjs";

test("the weekly view contains exactly seven dates, even across a year boundary", () => {
  const current = localDay("2026-12-31");
  assert.deepEqual(calendarWeekDays(current).map(dateKey),
    ["2026-12-28","2026-12-29","2026-12-30","2026-12-31","2027-01-01","2027-01-02","2027-01-03"]);
  assert.equal(dateKey(shiftCalendarWeek(current, 1)), "2027-01-07");
  assert.equal(shiftCalendarWeek(localDay("1900-01-01"), -1), null);
  assert.equal(shiftCalendarWeek(localDay("9999-12-31"), 1), null);
});

test("a multiday event can appear in both weeks without joining across the week boundary", () => {
  const week = calendarWeekDays(localDay("2026-12-17"));
  const event = { id: "a", status: "pending", eventStartDate: "2026-12-19", eventEndDate: "2026-12-21" };
  assert.equal(eventOverlapsDays(event, week[0], week[6]), true);
  assert.equal(eventOverlapsDays(event, localDay("2026-12-21"), localDay("2026-12-27")), true);
  assert.equal(eventOverlapsDays(event, localDay("2026-12-28"), localDay("2027-01-03")), false);
  assert.deepEqual(calendarMonthCells([event], week).slice(-2).map(cell => cell.range), ["start","end"]);
  assert.equal(eventOverlapsDays({ ...event, eventEndDate: "2026-12-01" }, week[0], week[6]), false);
});

test("monthly picker starts on Sunday, leaves adjacent months blank and handles leap months", () => {
  const days = monthlyPickerDays(localDay("2026-12-17"));
  assert.equal(days.length, 35);
  assert.deepEqual(days.slice(0, 7).map(day => day?.getDate() ?? null), [null,null,1,2,3,4,5]);
  assert.deepEqual(days.slice(-7).map(day => day?.getDate() ?? null), [27,28,29,30,31,null,null]);
  assert.equal(monthlyPickerDays(localDay("2028-02-01")).filter(Boolean).length, 29);
  assert.equal(monthlyPickerDays(localDay("2026-08-01")).length, 42);
});

test("the line marks Today in both the active week and swipe previews, independently of selection", () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const css = read("public/css/events-month-calendar-v1.css");
  const selector = ".event-week-strip .event-month-day:is(";
  const underline = css.split("\n").filter(line => line.includes(selector) && line.endsWith(")::after {"));
  assert.equal(underline.length, 1);
  assert.ok(underline[0].includes('[aria-current="date"], [data-preview-today="true"]'));
  assert.match(css,/aria-pressed="true"[^}]*> \.event-month-number \{\s*background: var\(--week-selected\)/);
  const client = read("components/events/EventsCalendarClient.jsx");
  assert.ok(client.includes('aria-current={sameDay(day,today) ? "date" : undefined}'));
  assert.ok(client.includes('data-preview-today={sameDay(day,today) ? "true" : undefined}'));
  assert.ok(client.includes('data-preview-selected={sameDay(day, preview.selected) ? "true" : undefined}'));
});
