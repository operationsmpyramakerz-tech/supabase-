import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const calendar = read('components/events/EventsCalendarClient.jsx');
const details = read('components/events/EventsDialogs.jsx');
const css = read('public/css/events.css');
test('Creator is an independent sibling of the event opener', () => {
  const ticket = calendar.slice(calendar.indexOf('function EventTicket'), calendar.indexOf('function DetailsModal'));
  assert.match(ticket, /<button type="button" className="event-ticket-open" onClick=\{onOpen\}/);
  assert.equal([...ticket.matchAll(/<button\b/g)].length, 2);
  assert.match(ticket, /<\/button>\s*\{hasCreator && <button/);
  assert.match(calendar, /<EventTicket key=\{event.id\} event=\{event\} onOpen=\{\(\) => openEventDetails\(event\)\}/);
  assert.doesNotMatch(ticket, /StatusPill|chevron-right|agenda-row-more/);
});
test('detail menu exposes only allowed actions, with archive distinct from delete', () => {
  assert.match(calendar, /canArchive=\{canEventAction\("archive", activeEvent\)\} canDelete=\{canEventAction\("delete", activeEvent\)\}/);
  assert.match(details, /canEdit && <button.*onRequestAction\("edit"\)/);
  assert.match(details, /canExport && <a .*href=\{`\/next\/api\/events\/pdf-direct\?id=/);
  assert.match(details, /!event.isArchived && canArchive && <button.*onRequestAction\("archive"\)/);
  assert.match(details, /canDelete && <button.*onRequestAction\("delete"\)/);
  assert.match(calendar, /"delete-event" : "archive-event", eventId: confirmation.eventId/);
  assert.match(calendar, /current.filter\(event => event.id !== updated.id\)/);
  assert.doesNotMatch(calendar, /admin\/verify|editAuth|AuthorizationModal/);
  assert.doesNotMatch(details, /Delete \/ Archive/);
});
test('Calendar has an X and order-style tools; legacy request details keep their controls', () => {
  assert.match(details, /\{!calendarMode && <div className="event-detail-actions">/);
  assert.match(details, /\{!calendarMode && <button type="button" className="event-detail-close"/);
  assert.match(details, /calendarMode && \(hasFooterButtons \|\| statusError\) && <footer className="event-detail-sheet-footer">/);
  assert.match(details, /className="event-details-chrome-icon event-details-close-x" disabled=\{busy\} aria-label="Close" onClick=\{onClose\}/);
  assert.match(details, /aria-label="Event history"[^>]*aria-haspopup="dialog"/);
  assert.doesNotMatch(details, /className="event-detail-sheet-close"/);
});
test('Update uses existing permitted status transitions and archive is read-only', () => {
  assert.match(details, /const canConfirmStatus = canWorkflowStatus && \["submitted", "cancelled"\]\.includes\(status\)/);
  assert.match(details, /const canDoneStatus = canWorkflowStatus && \["submitted", "in_progress", "cancelled"\]\.includes\(status\)/);
  assert.match(details, /const canCancelStatus = calendarMode && full && canCancel && !event.isArchived && confirmation !== "cancelled"/);
  assert.match(details, /onUpdateStatus\?\.\(choice.value\)/);
  assert.match(details, /if \(choice.value === "cancelled"\) onRequestAction\("cancel"\)/);
  assert.match(calendar, /if \(!event \|\| event.isArchived \|\| busy/);
  assert.match(calendar, /targetStatus === "in_progress" \? canConfirm && \["submitted", "cancelled"\]\.includes\(expectedStatus\)/);
  assert.match(calendar, /targetStatus === "completed" \? canConfirm && \["submitted", "in_progress", "cancelled"\]\.includes\(expectedStatus\)/);
  assert.match(calendar, /onUpdateStatus=\{targetStatus => updateStatus\(activeEvent, targetStatus\)\}/);
  assert.match(calendar, /updateStatus\(confirmation.event, "cancelled"\)/);
  assert.doesNotMatch(calendar, /Event approvals|request_workflow/);
});
test('sheet uses visual viewport height and a non-scrolling footer', () => {
  assert.match(details, /window.visualViewport/);
  assert.match(details, /"--event-sheet-height"/);
  assert.match(css, /height: var\(--event-sheet-height, 100dvh\) !important/);
  assert.match(css, /\.event-detail-v2--sheet > \.event-detail-body \{[\s\S]*?overflow: auto;/);
  assert.match(css, /\.event-detail-v2--sheet \.event-detail-sheet-footer \{[\s\S]*?flex: 0 0 auto/);
  assert.match(css, /max\(24px,env\(safe-area-inset-bottom,0px\)\)/);
});

test('PDF, History and Update share the fixed footer with their original gates', () => {
  const body = details.slice(details.indexOf('const content = ('), details.indexOf('<footer className="event-detail-sheet-footer">'));
  const footer = details.slice(details.indexOf('<footer className="event-detail-sheet-footer">'), details.indexOf('</footer>',details.indexOf('<footer className="event-detail-sheet-footer">')));
  assert.doesNotMatch(body, /className="event-details-tools"/);
  assert.match(body, /className="event-detail-hero"/);
  assert.match(details, /const hasFooterButtons = canExport \|\| canShowHistory \|\| canUpdateStatus/);
  assert.match(footer, /canExport && <a.*<span>PDF<\/span>/);
  assert.match(footer, /canShowHistory && <button.*<span>History<\/span>/);
  assert.match(footer, /canUpdateStatus && <div className="event-status-picker-anchor"[^>]*>[\s\S]*?<button ref=\{statusButton\}[\s\S]*?<span>Update Status<\/span>/);
  assert.ok(footer.indexOf('<span>PDF</span>') < footer.indexOf('<span>History</span>'));
  assert.ok(footer.indexOf('<span>History</span>') < footer.indexOf('<span>Update Status</span>'));
});
