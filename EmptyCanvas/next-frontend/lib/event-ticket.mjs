import { sameDay, startDate, endDate } from "./event-calendar-dates.mjs";

const format = (date, options) => date.toLocaleDateString("en-GB", options);
const number = { day: "numeric" };
const dayMonth = { day: "numeric", month: "short" };
const weekday = { weekday: "short" };

// Display state only. Approval and archive workflows keep their persisted semantics.
export function eventTicketState(value) {
  const status = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (status === "cancelled") return { tone: "red", label: "Cancelled" };
  if (status === "completed") return { tone: "green", label: "Completed" };
  if (status === "in_progress") return { tone: "yellow", label: "In Progress" };
  if (status === "confirmed") return { tone: "yellow", label: "Confirmed" };
  return { tone: "yellow", label: "Pending Confirmation" };
}

export function eventTicketDates(event) {
  const start = startDate(event);
  const end = endDate(event);
  if (!start) return { period: "Date", dates: "TBD", days: "", time: "" };
  const span = end && end > start && !sameDay(start, end);
  const sameMonth = !span || (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear());
  const crossYear = span && start.getFullYear() !== end.getFullYear();
  const raw = String(event?.eventStartDate ?? "");
  const dateTime = /[T ]\d{2}:\d{2}/.test(raw) ? new Date(raw) : null;
  const time = dateTime && Number.isFinite(dateTime.getTime())
    ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Cairo" }).format(dateTime)
    : "";
  return {
    period: crossYear ? `${start.getFullYear()}–${end.getFullYear()}` : format(start, sameMonth ? { month: "short", year: "numeric" } : { year: "numeric" }),
    dates: !span ? format(start, number) : (sameMonth ? `${format(start, number)}–${format(end, number)}` : `${format(start, dayMonth)} – ${format(end, dayMonth)}`),
    days: span ? `${format(start, weekday)}–${format(end, weekday)}` : format(start, weekday),
    time,
    wide: !sameMonth,
  };
}
