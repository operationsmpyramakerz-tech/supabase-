"use strict";

// Keep stored values and comparisons in 24-hour HH:mm format; only render AM/PM.
function eventClockParts(value) {
  const match = /^(?:([01]\d|2[0-3]):([0-5]\d))(?::[0-5]\d(?:\.\d+)?)?$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const hour = Number(match[1]);
  return { hour: String(hour % 12 || 12), minute: match[2], period: hour < 12 ? "AM" : "PM" };
}
function eventClock24(hour, minute, period) {
  if (!/^(?:[1-9]|1[0-2])$/.test(String(hour)) || !/^[0-5]\d$/.test(String(minute)) || !["AM","PM"].includes(period)) return "";
  return `${String(Number(hour) % 12 + (period === "PM" ? 12 : 0)).padStart(2,"0")}:${minute}`;
}
function formatEventClock(value, fallback = "—") {
  const p = eventClockParts(value);
  return p ? `${p.hour}:${p.minute} ${p.period}` : fallback;
}
const zone = "Africa/Cairo";
const dayKey = new Intl.DateTimeFormat("sv-SE", {timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"});
const dateTime = new Intl.DateTimeFormat("en-GB", {timeZone:zone,day:"2-digit",month:"short",year:"numeric",hour:"numeric",minute:"2-digit",hour12:true});
const localClock = new Intl.DateTimeFormat("en-GB", {timeZone:zone,hour:"numeric",minute:"2-digit",hour12:true});
const uppercasePeriod = label => label.replace(/\b(am|pm)\b/gi, v=>v.toUpperCase());
function eventDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}
function formatEventDateTime(value, fallback = "—") {
  const d = eventDate(value);
  return d ? uppercasePeriod(dateTime.format(d)) : fallback;
}
function formatEventDateRange(event = {}) {
  const start = eventDate(event.eventStartDate), end = eventDate(event.eventEndDate);
  if (!start) return "Date to be confirmed";
  const first = formatEventDateTime(start);
  if (!end || end.getTime() === start.getTime()) return first;
  return `${first} – ${dayKey.format(start) === dayKey.format(end) ? uppercasePeriod(localClock.format(end)) : formatEventDateTime(end)}`;
}
exports.eventClockParts = eventClockParts;
exports.eventClock24 = eventClock24;
exports.formatEventClock = formatEventClock;
exports.formatEventDateTime = formatEventDateTime;
exports.formatEventDateRange = formatEventDateRange;

// Calendar summary separates the date tile and time without changing stored values.
const summaryDate = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", year: "numeric" });
const summaryDay = new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric" });
const summaryMonth = new Intl.DateTimeFormat("en-GB", { timeZone: zone, month: "short" });
function formatEventSummarySchedule(event = {}) {
  const start = eventDate(event.eventStartDate), end = eventDate(event.eventEndDate);
  if (!start) return { day: "—", month: "", date: "Date to be confirmed", time: "" };
  const multiDay = end && dayKey.format(start) !== dayKey.format(end);
  const first = summaryDate.format(start);
  const startClock = uppercasePeriod(localClock.format(start));
  return {
    day: summaryDay.format(start),
    month: summaryMonth.format(start).toUpperCase(),
    date: multiDay ? `${first} – ${summaryDate.format(end)}` : first,
    time: end && end.getTime() !== start.getTime() ? `${startClock} – ${uppercasePeriod(localClock.format(end))}` : startClock,
  };
}
exports.formatEventSummarySchedule = formatEventSummarySchedule;
