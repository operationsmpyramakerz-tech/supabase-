import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const calendar = read('components/events/EventsCalendarClient.jsx');
const details = read('components/events/EventsDialogs.jsx');
const css = read('public/css/events.css');
test('ticket is one interactive control without a secondary opener', () => {
  const ticket = calendar.slice(calendar.indexOf('function EventTicket'), calendar.indexOf('function DetailsModal'));
  assert.match(ticket, /<button type="button" className="event-ticket-open" onClick=\{onOpen\}/);
  assert.equal([...ticket.matchAll(/<button\b/g)].length, 1);
  assert.match(calendar, /<EventTicket key=\{event.id\} event=\{event\} onOpen=\{\(\) => openEventDetails\(event\)\}/);
  assert.doesNotMatch(ticket, /StatusPill|chevron-right|agenda-row-more/);
});
test('edit, PDF and archive remain in the detail sheet behind the original gates', () => {
  assert.match(calendar, /canEdit=\{canEdit\} canExport=\{canExport\} canArchive=\{canArchive\}/);
  assert.match(details, /canEdit && !event.isArchived && <button.*onRequestAction\("edit"\)/);
  assert.match(details, /canExport && <a href=\{`\/next\/api\/events\/pdf-direct\?id=/);
  assert.match(details, /canArchive && !event.isArchived && <button.*onRequestAction\("archive"\)/);
  assert.match(calendar, /canArchiveRequests && canOpenRequests && featureAllowed\(account, "events.requests.archive"\)/);
  assert.match(calendar, /archive-event", eventId: confirmation.eventId/);
  assert.match(calendar, /isArchived: body.event.isArchived/);
  assert.match(read('app/events-calendar/page.jsx'), /canArchiveRequests=\{hasEventRequestsAdminAccess\(pageData.account\)\}/);
  assert.match(read('app/api/events/mutations-direct/route.js'), /hasEventRequestsAdminAccess\(gate.account[\s\S]*?assertEventRequestScope\(gate.account, "events.requests.archive"/);
});
test('Calendar detail removes header actions but retains them in legacy request details', () => {
  assert.match(details, /\{!calendarMode && <div className="event-detail-actions">/);
  assert.match(details, /\{!calendarMode && <button type="button" className="event-detail-close"/);
  assert.match(details, /calendarMode && <footer className="event-detail-sheet-footer">/);
  assert.match(details, /className="event-detail-sheet-close" disabled=\{busy\} onClick=\{onClose\}/);
});
test('Update uses existing permitted status transitions and archive is read-only', () => {
  assert.match(details, /const canConfirmStatus = calendarMode && Boolean\(showWorkflow\)/);
  assert.match(details, /const canCancelStatus = calendarMode && full && canCancel && !event.isArchived && confirmation !== "cancelled"/);
  assert.match(details, /canConfirmStatus && <button[\s\S]*?onConfirmEvent\(\)/);
  assert.match(details, /canCancelStatus && <button[\s\S]*?onRequestAction\("cancel"\)/);
  assert.match(calendar, /activeEvent.isArchived \|\| eventConfirmation\(activeEvent.status\) !== "pending"/);
  assert.match(calendar, /targetStatus: "in_progress"/);
  assert.match(calendar, /requestAction: "cancel"/);
});
test('sheet uses visual viewport height and a non-scrolling footer', () => {
  assert.match(details, /window.visualViewport/);
  assert.match(details, /"--event-sheet-height"/);
  assert.match(css, /height: var\(--event-sheet-height, 100dvh\) !important/);
  assert.match(css, /\.event-detail-v2--sheet > \.event-detail-body \{[\s\S]*?overflow: auto;/);
  assert.match(css, /\.event-detail-v2--sheet \.event-detail-sheet-footer \{[\s\S]*?flex: 0 0 auto/);
  assert.match(css, /max\(24px,env\(safe-area-inset-bottom,0px\)\)/);
});
