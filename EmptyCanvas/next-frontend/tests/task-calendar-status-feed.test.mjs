import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("../components/task-management/TaskManagementClient.jsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/css/task-management-calendar-only-v1.css", import.meta.url), "utf8");
const mobile = source.slice(source.indexOf("function MobileTaskDashboard("), source.indexOf("function ProjectCard("));
const desktop = source.slice(source.indexOf("function CalendarAgenda("), source.indexOf("function MobileTaskDashboard("));

test("all three task views distinguish today from the selected day", () => {
  assert.match(source, /CALENDAR_ONLY_VIEWS = new Set\(\["all", "my", "delegated"\]\)/);
  assert.match(mobile, /const current = key === todayValue/);
  assert.match(mobile, /aria-current=\{current \? "date" : undefined\}/);
  assert.match(desktop, /aria-current=\{key === todayKey\(\) \? "date" : undefined\}/);
  assert.match(css, /tm-mobile-week-day\.is-today:not\(\.is-selected\) \{[\s\S]*?border-color: #111214 !important/);
  assert.match(css, /tm-calendar-day\.is-today \{[\s\S]*?outline: 2px solid #111214/);
});

test("each status opens all matching non-archived tasks across dates, not just the selected date", () => {
  assert.match(mobile, /const liveTickets = allTickets\.filter\(\(ticket\) => !ticket\?\.isArchived\)/);
  assert.match(mobile, /liveTickets\.filter\(\(ticket\) => activeStatus === "all" \|\| ticket\?\.status === activeStatus\)/);
  assert.match(mobile, /\.filter\(\(ticket\) => statusBrowse \|\| dateKey\(ticket\?\.dueDate\) === selectedDate\)/);
  assert.match(desktop, /const selectedTasks = statusBrowse \? tickets : tickets\.filter/);
  assert.match(source, /const agendaTickets = useMemo\(\(\) => tickets\.filter\(\(ticket\) => status === "archived" \? ticket\.isArchived : \(!ticket\.isArchived/);
  assert.match(mobile, /statusBrowse \? "ALL DATES"/);
  assert.match(mobile, /statusBrowse \? "No tasks with this status" : "No tasks on this date"/);
  for (const status of ["not_started", "in_progress", "completed"]) {
    assert.ok(mobile.includes('onStatusChange(activeStatus === "'+status+'" ? "all" : "'+status+'")'));
    assert.ok(mobile.includes('aria-pressed={activeStatus === "'+status+'"}'));
  }
});
test("clear and date selection restore the calendar without changing archive or detail authorization", () => {
  assert.match(source, /const selectCalendarDate = \(key\) => \{[\s\S]*?setSelectedDate\(key\)[\s\S]*?TASK_STATUS_CARDS\.some\(\(\[statusKey\]\) => statusKey === status\)\) setStatus\("all"\)/);
  assert.match(mobile, /aria-label="Return to selected date"/);
  assert.match(desktop, /aria-label="Return to selected date"/);
  assert.match(source, /onSelectDate=\{selectCalendarDate\}/);
  assert.match(source, /detail-direct\?id=\$\{encodeURIComponent\(ticket.id\)\}&view=\$\{encodeURIComponent\(view\)\}/);
  assert.match(mobile, /onClick=\{\(\) => onOpenTicket\(ticket\)\}/);
  assert.match(mobile, /due \? String\(due.getDate\(\)\).+ : "—"/);
});
