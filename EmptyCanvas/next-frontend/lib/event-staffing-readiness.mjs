import { validStaffingDay } from "./event-staffing.mjs";

const DAY_MS = 86400000;
const dayNumber = day => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const dateString = number => new Date(number * DAY_MS).toISOString().slice(0, 10);
const zero = () => ({ required: 0, covered: 0, missing: 0 });

function addCounts(total, counts) {
  total.required += counts.required;
  total.covered += counts.covered;
  total.missing += counts.missing;
}

export function eventStaffingReadiness({ from, to, slots = [] }) {
  if (!validStaffingDay(from) || !validStaffingDay(to) || from > to) return null;
  const first = dayNumber(from), last = dayNumber(to);
  const totals = zero();
  const days = new Map();
  for (const slot of slots) {
    if (!validStaffingDay(slot.day) || slot.day < from || slot.day > to) continue;
    const required = Number(slot.required);
    if (!(required > 0)) continue;
    // Cap each shift before grouping: extra people at one station never cover another shift.
    const covered = Math.min(required, Math.max(0, Number(slot.confirmed) || 0));
    const counts = { required, covered, missing: required - covered };
    if (!days.has(slot.day)) days.set(slot.day, { ...zero(), day: slot.day, stations: new Map() });
    const day = days.get(slot.day);
    const name = (slot.station || "").trim();
    const key = name.toLowerCase();
    if (!day.stations.has(key)) day.stations.set(key, { ...zero(), name, key, roles: new Map() });
    const station = day.stations.get(key);
    if (!station.roles.has(slot.role)) station.roles.set(slot.role, { ...zero(), role: slot.role });
    addCounts(station.roles.get(slot.role), counts);
    addCounts(station, counts);
    addCounts(day, counts);
    addCounts(totals, counts);
  }
  const timeline = [];
  let next = first;
  const gap = (start, end) => ({ unplanned: true, from: dateString(start), to: dateString(end), count: end - start + 1 });
  for (const day of [...days.values()].sort((a, b) => a.day.localeCompare(b.day))) {
    const index = dayNumber(day.day);
    if (next < index) timeline.push(gap(next, index - 1));
    const stations = [...day.stations.values()].sort((a, b) => b.missing - a.missing || a.name.localeCompare(b.name));
    timeline.push({ ...day, stations: stations.map(station => ({ ...station, roles: [...station.roles.values()] })) });
    next = index + 1;
  }
  if (next <= last) timeline.push(gap(next, last));
  return { ...totals, dayCount: last - first + 1, plannedDays: days.size, timeline };
}
