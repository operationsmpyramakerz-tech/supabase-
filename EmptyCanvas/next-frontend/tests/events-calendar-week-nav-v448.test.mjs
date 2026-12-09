import test from 'node:test';
import assert from 'node:assert/strict';
import { hasEventsNextWeek, startOfWeek, localDay, eventOnDate, isScheduledEvent } from '../lib/event-calendar-dates.mjs';

const week = startOfWeek(localDay('2026-11-17'));
const event = (start, end = null, fields = {}) => ({ eventStartDate: start, eventEndDate: end, status: 'submitted', ...fields });

test('hint includes Monday and Sunday of the next displayed week', () => {
  for (const date of ['2026-11-23','2026-11-24','2026-11-29']) assert.equal(hasEventsNextWeek(week, [event(date)]), true);
});
test('hint ignores current week, later weeks and empty calendars', () => {
  for (const date of ['2026-11-16','2026-11-22','2026-11-30','2026-12-01']) assert.equal(hasEventsNextWeek(week, [event(date)]), false);
  assert.equal(hasEventsNextWeek(week, []), false);
});
test('multi-day events overlapping the next week are included', () => {
  for (const dates of [['2026-11-21','2026-11-23'],['2026-11-29','2026-12-02'],['2026-11-10','2026-12-02']]) {
    assert.equal(hasEventsNextWeek(week, [event(...dates)]), true);
  }
  assert.equal(hasEventsNextWeek(week,[event('2026-11-21','2026-11-22')]),false);
});
test('archived and cancelled events do not trigger the hint; pending and confirmed events do', () => {
  for (const fields of [{isArchived:true},{status:'cancelled'}]) {
    const item = event('2026-11-24',null,fields);
    assert.equal(isScheduledEvent(item),false);
    assert.equal(hasEventsNextWeek(week,[item]),false);
  }
  for (const status of ['submitted','approved','confirmed','in_progress']) assert.equal(hasEventsNextWeek(week,[event('2026-11-24',null,{status})]),true);
});
test('navigation recalculates for the newly displayed week, including year boundaries', () => {
  const items = [event('2026-11-24')];
  assert.equal(hasEventsNextWeek(week,items),true);
  assert.equal(hasEventsNextWeek(localDay('2026-11-24'),items),false);
  assert.equal(hasEventsNextWeek(localDay('2026-12-27'),[event('2027-01-01')]),true);
});
test('date matching remains consistent with existing calendar dots', () => {
  const item = event('2026-11-24T08:00:00Z','2026-11-26T17:00:00Z');
  assert.equal(eventOnDate(item,localDay('2026-11-24')),true);
  assert.equal(eventOnDate(item,localDay('2026-11-27')),false);
  assert.equal(hasEventsNextWeek(week,[item]),true);
  assert.equal(hasEventsNextWeek(week,[event('invalid'),event(null),event('2026-11-27','2026-11-24')]),false);
});
