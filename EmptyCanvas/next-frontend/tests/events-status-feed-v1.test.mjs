import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { eventConfirmation } from '../lib/event-confirmation.mjs';
import { isScheduledEvent } from '../lib/event-calendar-dates.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const client = read('components/events/EventsCalendarClient.jsx');
const css = read('public/css/events.css');

test('event overview buttons toggle all-date lists using the same groups as the totals', () => {
  assert.match(client, /all: events,\s*pending: scheduled\.filter\(event => eventConfirmation\(event.status\) === "pending"\),\s*confirmed: scheduled\.filter\(event => eventConfirmation\(event.status\) === "confirmed"\),\s*archived,/);
  assert.match(client, /count: summaryLists\[stat.key\]\.length/);
  assert.match(client, /aria-pressed=\{summaryView === stat.key\}/);
  assert.match(client, /setSummaryView\(current => current === stat.key \? null : stat.key\)/);
  assert.match(client, /\[\.\.\.summaryLists\[selectedSummary.key\]\]\.sort/);
  const events = [
    {status: 'submitted'}, {status: 'in_progress'}, {status: 'completed'},
    {status: 'cancelled'}, {status: 'completed', isArchived: true}
  ];
  const scheduled = events.filter(isScheduledEvent);
  assert.equal(scheduled.filter(e => eventConfirmation(e.status) === 'pending').length, 1);
  assert.equal(scheduled.filter(e => eventConfirmation(e.status) === 'confirmed').length, 2);
  assert.equal(events.filter(e => e.isArchived).length, 1);
});

test('status views bypass date and ordinary filters while preserving header search', () => {
  assert.match(client, /if \(!selectedSummary\) \{\s*if \(filter !== "all" && eventConfirmation\(event.status\) !== filter\) return false;\s*if \(activeList === "upcoming" && endDate\(event\) < selectedDate\) return false;\s*\}\s*return [^\n]+\.includes\(lower\(search\)\)/);
  assert.match(client, /function selectDate\(day\) \{\s*setSummaryView\(null\);/);
  assert.match(client, /aria-label="Return to calendar view" onClick=\{\(\) => \{setSummaryView\(null\);setOpenMenuId\(null\);\}\}/);
  assert.match(client, /selectedSummary\?\.key === "all" && event.isArchived/);
  assert.match(client, /No events in this category/);
  assert.match(client, /onClick=\{\(\) => openEventDetails\(event\)\}/);
});

test('today is distinctly outlined regardless of the active day, and status styles are scoped', () => {
  assert.match(client, /aria-current=\{sameDay\(day,today\) \? "date" : undefined\}/);
  assert.match(css, /\.agenda-v2\.events-calendar-shell \.agenda-calendar \.agenda-day\.is-today:not\(\.is-selected\) \{\s*border-color: #111214 !important;/);
  assert.match(css, /\.agenda-day\.is-today\.is-selected \{\s*outline: 2px solid #111214 !important;/);
  assert.match(css, /\.agenda-stat\[aria-pressed="true"\] \{\s*outline: 2px solid #f97316;/);
  assert.match(read('app/events-calendar/page.jsx'), /events\.css\?v=agenda-details-v460-status-feed-v1/);
});
