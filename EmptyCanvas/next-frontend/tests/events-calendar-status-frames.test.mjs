import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const file = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

test("date number and legend use matching status frames rather than dots", () => {
  const client = file("components/events/EventsCalendarClient.jsx");
  const css = file("public/css/events-month-calendar-v1.css");
  assert.match(client, /states\.length > 1 \? "mixed" : states\[0\]/);
  assert.match(client, /className="event-month-number" data-event-frame=\{frame\}/);
  assert.doesNotMatch(client, /event-month-dots|agenda-dot--/);
  for (const status of ["pending", "confirmed"]) {
    assert.match(client, new RegExp(`className="event-month-key" data-event-frame="${status}"`));
    assert.match(css, new RegExp(`data-event-frame="${status}"`));
  }
  assert.match(css, /data-event-frame="mixed"[^}]+var\(--event-frame-confirmed\)[^}]+var\(--event-frame-pending\)/);
  assert.match(css, /aria-pressed="true"\] > \.event-month-number\[data-event-frame\]::after \{ inset: -2px/);
});

test("the date-jump button keeps its original action and uses a multicolor calendar", () => {
  const picker = file("components/events/EventDateJump.jsx");
  assert.match(picker, /aria-label="Go to date"[^>]+onClick=\{open\}[\s\S]*?event-month-agenda-art/);
  assert.match(picker, /fill="#ed4945"/);
  assert.match(picker, /stroke="#7c818c"/);
  assert.match(picker, /onJump\(target\)/);
});
