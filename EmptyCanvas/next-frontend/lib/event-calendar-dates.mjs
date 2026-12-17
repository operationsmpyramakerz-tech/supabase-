import { eventConfirmation } from "./event-confirmation.mjs";

export function localDay(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const raw = String(value ?? "").trim();
  const dateOnly = raw.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const parsed = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

export function startOfDay(value = new Date()) {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate());
}

export function startOfWeek(value = new Date()) {
  const first = startOfDay(value);
  first.setDate(first.getDate() - (first.getDay() + 6) % 7);
  return first;
}

export function dateKey(value) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

export function sameDay(first, second) {
  return Boolean(first && second && dateKey(first) === dateKey(second));
}

export function startDate(event) {
  return localDay(event?.eventStartDate);
}

export function endDate(event) {
  return localDay(event?.eventEndDate) || startDate(event);
}

export function eventOnDate(event, day) {
  const start = startDate(event);
  const end = endDate(event);
  if (!start || !end) return false;
  const time = startOfDay(day).getTime();
  return time >= start.getTime() && time <= end.getTime();
}

// Cancelled events have calendar frames, but do not become scheduled or upcoming.
export function calendarFrameForDay(events, day) {
  const matches = events.filter(event => event && !event.isArchived && eventOnDate(event, day));
  return describeDay(matches);
}

function describeDay(matches) {
  const present = new Set(matches.map(event => eventConfirmation(event.status)));
  const states = ["confirmed","pending","cancelled"].filter(state => present.has(state));
  return { count: matches.length, states, frame: states.join("-") || undefined };
}

// A joined outline is safe only when both cells refer to the same exclusive
// event. Split at a Sunday boundary or where several events share a day.
export function calendarMonthCells(events, days) {
  const rows = days.map(day => {
    const inBounds = day.getFullYear() >= CALENDAR_FIRST_YEAR && day.getFullYear() <= CALENDAR_LAST_YEAR;
    const matches = inBounds ? events.filter(event => event && !event.isArchived && eventOnDate(event, day)) : [];
    return { day, ...describeDay(matches), eventId: matches.length === 1 ? matches[0].id : null };
  });
  return rows.map(({ day, count, states, frame, eventId }, index) => {
    const joins = neighbor => Boolean(eventId && rows[neighbor]?.eventId === eventId && rows[neighbor]?.frame === frame);
    const left = index % 7 > 0 && joins(index - 1);
    const right = index % 7 < 6 && joins(index + 1);
    return { day, count, states, frame, range: left && right ? "middle" : left ? "end" : right ? "start" : undefined };
  });
}

// Only events that can still take place affect the upcoming list and next-period hints.
export function isScheduledEvent(event) {
  return Boolean(event && !event.isArchived && eventConfirmation(event.status) !== "cancelled");
}

// The hint refers only to the week immediately following the displayed week.
// Calendar-day arithmetic (not millisecond offsets) also handles DST changes.
export function hasEventsNextWeek(week, events) {
  const nextStart = startOfWeek(week);
  nextStart.setDate(nextStart.getDate() + 7);
  const nextEnd = new Date(nextStart);
  nextEnd.setDate(nextEnd.getDate() + 6);
  return events.some(event => {
    if (!isScheduledEvent(event)) return false;
    const start = startDate(event);
    const end = endDate(event);
    return Boolean(start && end && start <= end && start <= nextEnd && end >= nextStart);
  });
}

export const CALENDAR_FIRST_YEAR = 1900;
export const CALENDAR_LAST_YEAR = 9999;

export function daysInCalendarMonth(year, month) {
  if (!Number.isInteger(year) || year < CALENDAR_FIRST_YEAR || year > CALENDAR_LAST_YEAR
    || !Number.isInteger(month) || month < 1 || month > 12) return 0;
  return new Date(year, month, 0).getDate();
}

export function calendarDate(year, month, day) {
  const days = daysInCalendarMonth(year, month);
  return Number.isInteger(day) && day >= 1 && day <= days ? new Date(year, month - 1, day) : null;
}

export function calendarMonthDays(date) {
  const month = date.getMonth();
  const year = date.getFullYear();
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const cells = Math.ceil((offset + daysInCalendarMonth(year, month + 1)) / 7) * 7;
  return Array.from({ length: cells }, (_, index) => new Date(year, month, index + 1 - offset));
}

export function shiftCalendarMonth(date, direction) {
  const target = new Date(date.getFullYear(), date.getMonth() + direction, 1);
  const year = target.getFullYear();
  const month = target.getMonth() + 1;
  return calendarDate(year, month, Math.min(date.getDate(), daysInCalendarMonth(year, month)));
}

export function hasEventsNextMonth(date, events) {
  const start = new Date(date.getFullYear(), date.getMonth() + 1, 1);
  const end = new Date(date.getFullYear(), date.getMonth() + 2, 0);
  return events.some(event => {
    if (!isScheduledEvent(event)) return false;
    const first = startDate(event);
    const last = endDate(event);
    return Boolean(first && last && first <= last && first <= end && last >= start);
  });
}

export function calendarWeekDays(date) {
  const first = startOfWeek(date);
  return Array.from({ length: 7 }, (_, index) =>
    new Date(first.getFullYear(), first.getMonth(), first.getDate() + index));
}

export function shiftCalendarWeek(date, direction) {
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate() + direction * 7);
  return calendarDate(target.getFullYear(), target.getMonth() + 1, target.getDate());
}

export function eventOverlapsDays(event, firstDay, lastDay) {
  const first = startDate(event);
  const last = endDate(event);
  return Boolean(first && last && first <= last && first <= lastDay && last >= firstDay);
}

// The month-picker layout starts on Sunday and leaves adjacent-month cells blank.
export function monthlyPickerDays(date) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const offset = new Date(year, month, 1).getDay();
  const days = daysInCalendarMonth(year, month + 1);
  return Array.from({ length: Math.ceil((offset + days) / 7) * 7 }, (_, index) => {
    const day = index + 1 - offset;
    return day >= 1 && day <= days ? calendarDate(year, month + 1, day) : null;
  });
}
