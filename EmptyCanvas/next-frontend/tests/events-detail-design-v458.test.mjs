import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const load = p => readFileSync(new URL(`../${p}`,import.meta.url),'utf8');
const jsx = load('components/events/EventsDialogs.jsx');
const css = load('public/css/events.css').split('/* V458')[1] + '\n' + load('public/css/event-details-redesign-v1.css');
const icons = load('components/events/EventIcon.jsx');
test('floating badge belongs to the sheet rather than the scroll body and title is centered',()=>{
  assert.match(jsx,/calendarMode && <span className="event-detail-floating-icon"[\s\S]*?<div className="event-detail-body"[^>]*>\s*\{calendarMode && <>[\s\S]*?<h2 className="event-detail-sheet-title">\{event\.eventCode \|\| "Event request"\}/);
  assert.match(css,/overflow: visible !important/);
  assert.match(css,/top: -26px !important; left: 0 !important; right: 0 !important;\s*width: 52px; height: 52px; margin: 0 auto !important/);
  assert.match(css,/transform: none !important; animation: none !important/);
  assert.match(css,/\.event-detail-sheet-title \{[\s\S]*?text-align: center/);
});
test('approved white summary includes actual execution label and independent status styles',()=>{
  assert.match(jsx,/const statusLabel = calendarMode \? eventExecutionLabel\(event.status\) : eventConfirmationLabel\(event.status\)/);
  assert.match(jsx,/event-overview-status--\$\{statusTone\}[\s\S]*?\{statusLabel\}/);
  assert.match(css,/\.event-overview-summary \{[\s\S]*?background: var\(--ed-surface\)/);
  assert.match(jsx,/calendarMode \? <CalendarEventSummary/);
  assert.match(css,/\.event-overview-name::before/);
  assert.match(css,/event-overview-status--completed/);
  assert.match(css,/event-overview-status--cancelled/);
});
test('summary and fields are compact and accessible without removing restricted details gates',()=>{
  assert.match(css,/\.event-overview-metrics \{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(jsx,/\{full && <div className="event-overview-metrics">/);
  assert.match(jsx,/calendarMode \? "Organization & Contacts" : "Contact Information"/);
  assert.match(jsx,/calendarMode && mapUrl && <a className="event-detail-map"/);
  assert.match(jsx,/\{!calendarMode && venuePanel\(\)\}/);
  assert.match(jsx,/const mapUrl = full \? safeUrl\(event.locationUrl\) : ""/);
  assert.match(jsx,/label="Utilities" icon=\{calendarMode \? "zap" : undefined\} wide=\{calendarMode\} highlight=\{calendarMode\}/);
  assert.match(jsx,/label="Phone" icon=\{calendarMode \? "phone" : undefined\}/);
  for(const icon of ['phone','mail','building','zap','"refresh-cw"'])assert.match(icons,new RegExp(`\\n    ${icon}:`));
  assert.match(jsx,/calendarMode && item.id === "marketing" \? "Media" : calendarMode && item.id === "projects" \? "Stations" : calendarMode && item.id === "logistics" \? "Logistics" : item.label/);
  assert.match(jsx,/tab === "marketing"[\s\S]*?Marketing Materials/);
});
test('Update is anchored in the existing footer, with transition guards and safe-area clearance',()=>{
  assert.match(jsx,/className="event-detail-sheet-buttons"[^>]*>[\s\S]*?canUpdateStatus && <div className="event-status-picker-anchor"[\s\S]*?<button ref=\{statusButton\}[^>]*className="event-detail-sheet-update"/);
  assert.match(css,/\.event-detail-sheet-buttons \{\s*direction: ltr/);
  assert.match(css,/\.event-status-picker-anchor > \.event-detail-sheet-update \{[\s\S]*?background: #ed5b00 !important/);
  assert.match(css,/\.event-status-picker-trigger-close/);
  assert.match(css,/padding: 8px 12px calc\(8px \+ var\(--event-sheet-safe-inset\) \+ var\(--event-sheet-gesture-extension, 0px\)\) !important/);
  assert.match(jsx,/canCancelStatus = calendarMode && full && canCancel && !event.isArchived/);
});
test('dark variables override the same sheet selector and versioned CSS is refreshed',()=>{
  assert.match(css,/:is\(html\[data-theme="dark"\],body.dark-mode,body\[data-theme="dark"\]\) \.events-modal-overlay\.event-detail-overlay\.event-detail-overlay--sheet > \.events-modal\.event-detail-v2--sheet \{/);
  assert.match(load('app/events-calendar/page.jsx'),/events\.css\?v=event-status-picker-anchor-v2/);
});
