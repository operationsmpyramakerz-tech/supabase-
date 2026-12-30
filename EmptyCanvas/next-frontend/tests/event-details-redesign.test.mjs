import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {formatEventSummarySchedule} from '../lib/event-time-display.cjs';
import {eventStaffingReadiness} from '../lib/event-staffing-readiness.mjs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('approved event summary matches Cairo date and twelve-hour range',()=>{
  assert.deepEqual(formatEventSummarySchedule({eventStartDate:'2027-01-20T06:00:00Z',eventEndDate:'2027-01-20T12:00:00Z'}),{day:'20',month:'JAN',date:'Wed, 20 Jan 2027',time:'8:00 AM – 2:00 PM'});
  const overnight=formatEventSummarySchedule({eventStartDate:'2027-01-20T21:30:00Z',eventEndDate:'2027-01-20T22:30:00Z'});
  assert.match(overnight.date,/20 Jan 2027.*21 Jan 2027/);
  assert.equal(overnight.time,'11:30 PM – 12:30 AM');
  assert.equal(formatEventSummarySchedule({eventStartDate:'invalid'}).time,'');
});
test('progress only reflects covered target positions and never surplus',()=>{
  const summary=eventStaffingReadiness({from:'2027-01-20',to:'2027-01-20',slots:[{day:'2027-01-20',station:'A',required:1,confirmed:4,role:'instructor'},{day:'2027-01-20',station:'B',required:2,confirmed:0,role:'instructor'}]});
  assert.equal(summary.covered,1);assert.equal(summary.required,3);assert.equal(summary.missing,2);
  const component=read('components/events/EventStationCoverage.jsx');
  assert.match(component,/Math.round\(100 \* summary.covered \/ summary.required\)/);
  assert.match(component,/role="progressbar".*aria-valuenow=\{percent\}/);
});
test('redesign keeps sensitive details gated and actions wired',()=>{
  const component=read('components/events/EventsDialogs.jsx');
  assert.match(component,/\{full && <div className="event-overview-metrics">/);
  assert.doesNotMatch(component,/Staffing Readiness|overallCoverage|<EventReadiness/);
  assert.match(component,/showStaffing && tab === "staffing" \? <EventStaffingPanel/);
  assert.match(component,/enabled: showCoverage && tab === "projects"/);
  assert.match(component,/canExport && <a aria-label="Download PDF"/);
  assert.match(component,/canShowHistory && <button/);
  assert.match(component,/canUpdateStatus && <div className="event-status-picker-anchor"/);
  assert.match(component,/!event.isArchived && canEdit/);
});

test('redesign styles load last in their own small stylesheet, compatible with the Update Center limit',()=>{
  const page=read('app/events-calendar/page.jsx');
  assert.match(page,/event-details-redesign-v1\.css\?v=20261230-staffing-connected-tabs"\]}/);
  const css=read('public/css/event-details-redesign-v1.css');
  assert.match(css,/event-overview-summary/);
  assert.ok(Buffer.byteLength(css,'utf8') < 256*1024);
  assert.doesNotMatch(read('public/css/events.css'),/Event Details 2026-12-29/);
});

test('outer sheet is transparent and the scroll surface paints the single rounded shape',()=>{
  const css=read('public/css/event-details-redesign-v1.css');
  assert.match(css,/event-detail-v2--sheet \{[\s\S]*?border-radius: 28px 28px 0 0 !important;[\s\S]*?background: transparent !important;/);
  assert.match(css,/event-detail-body \{[\s\S]*?background: var\(--ed-sheet-bg\) !important;[\s\S]*?border-radius: 28px 28px 0 0 !important;/);
});
test('the blur is painted on a separate full-size scrim, not the sheet layer',()=>{
  const css=read('public/css/event-details-redesign-v1.css');
  assert.match(css,/event-detail-overlay--sheet \{[\s\S]*?backdrop-filter: none !important;/);
  assert.match(css,/event-detail-overlay--sheet::before \{[\s\S]*?inset: 0;[\s\S]*?backdrop-filter: blur\(8px\);[\s\S]*?pointer-events: none;/);
});

test('Calendar overview groups organization and contact separately without duplicated school or metadata',()=>{
  const component=read('components/events/EventsDialogs.jsx');
  const summary=component.split('function CalendarEventSummary')[1].split('function DetailField')[0];
  assert.doesNotMatch(summary,/organizationName/);
  const calendarOverview=component.split('title="Organization" icon="building"')[1].split('</> : full && <DetailPanel')[0];
  assert.match(calendarOverview,/School \/ Organization[\s\S]*Governorate[\s\S]*event-overview-location-button[\s\S]*<\/DetailPanel>/);
  assert.match(calendarOverview,/\{full && <DetailPanel title="Contact Information"[\s\S]*Contact person[\s\S]*Phone[\s\S]*Email/);
  assert.doesNotMatch(calendarOverview,/Requested by|Created/);
  assert.match(calendarOverview,/href=\{mapUrl\} target="_blank" rel="noopener noreferrer"/);
});

test('calendar detail reuses connected tabs while preserving permission-filtered sections and accessible labels',()=>{
  const component=read('components/events/EventsDialogs.jsx');
  const shared=read('components/orders/ConnectedOrderStatusTabs.jsx');
  const css=read('components/orders/ConnectedOrderStatusTabs.module.css');
  assert.match(component,/ConnectedOrderStatusTabs tabs=\{tabs.map/);
  assert.match(component,/active=\{tab\} onChange=\{changeTab\}/);
  assert.match(component,/fill eventDetail Icon=\{EventIcon\}/);
  assert.match(shared,/eventDetail && styles.eventDetail/);
  assert.match(shared,/aria-label=\{item.label\}/);
  assert.match(shared,/isActive \? <span className=\{styles.label\}/);
  assert.match(shared,/Icon = ClassicOrderIcon/);
  assert.match(css,/viewport.eventDetail/);
});
test('single-day staffing has no duplicate header or date, but multi-day planning and role cost controls remain',()=>{
  const panel=read('components/events/EventStaffingPanel.jsx');
  const roles=read('components/events/EventStaffingDailyPlan.jsx');
  assert.match(panel,/\{from !== to && <div className="event-staffing-top event-staffing-day-picker"/);
  assert.doesNotMatch(panel,/<h3>Daily staffing/);
  assert.doesNotMatch(roles,/Daily requirements<\/h4>/);
  assert.match(roles,/canEdit && <header/);
  assert.match(roles,/styles.roleCardMetrics[\s\S]*Required[\s\S]*Per person[\s\S]*<small>Total/);
  assert.match(roles,/incomplete\?"Known estimated cost":"Daily estimated cost"/);
  assert.match(panel,/role=\{selectedRole\}/);
  assert.match(panel,/day,\s*payload/);
  assert.match(roles,/await save\("daily-plan"/);
});

test('role and add forms use a shared native bottom sheet, preserving the staffing list and scoped invitations',()=>{
  const panel=read('components/events/EventStaffingPanel.jsx');
  const roles=read('components/events/EventStaffingDailyPlan.jsx');
  const sheet=read('components/events/EventStaffingSheet.jsx');
  const details=read('components/events/EventsDialogs.jsx');
  assert.match(roles,/styles.roleCard[\s\S]*<EventStaffingSheet/);
  assert.match(roles,/item \|\| editing/);
  assert.match(roles,/title=\{item \? \(editing \? "Edit "/);
  assert.match(roles,/roleInvitations.*hidden=\{editing\}/);
  assert.match(panel,/roleInvitations=\{data.costReady[\s\S]*role=\{selectedRole\}/);
  assert.match(sheet,/node.showModal\(\)/);
  assert.match(sheet,/onCancel=\{e=>\{e.preventDefault\(\);e.stopPropagation\(\);close\(\);\}/);
  assert.match(sheet,/if\(!busy\) onClose\(\)/);
  assert.match(details,/document.querySelector\("dialog\[data-event-staffing-sheet\]\[open\]"\)/);
});

test('recipient selection is an independent modal and the opaque sheet remains anchored to the bottom',()=>{
  const sheet=read('components/events/EventStaffingSheet.jsx');
  const css=read('components/events/EventStaffingDailyPlan.module.css');
  const invites=read('components/events/EventDayInvitations.jsx');
  assert.match(css,/inset:var\(--event-sheet-top,var\(--staff-sheet-top,0px\)\) 0 auto;/);
  assert.doesNotMatch(css,/staff-sheet-bottom/);
  assert.match(sheet,/--staff-sheet-height/);
  assert.match(css,/height:calc\(min\(var\(--event-sheet-height,var\(--staff-sheet-height,100dvh\)\),100dvh\) \+ var\(--event-sheet-gesture-extension,0px\)\)/);
  assert.match(css,/align-items:flex-end/);
  assert.match(css,/padding-bottom:var\(--event-sheet-gesture-extension,0px\)/);
  assert.match(sheet,/className=\{styles.sheetFrame\}/);
  assert.match(invites,/directory && !legacyOnly && <EventStaffingSheet/);
  assert.match(invites,/closeLabel="Close recipients"/);
  assert.match(invites,/setReview\(\{recipients:selected,details:directory.details,revision:directory.revision\}\)/);
  assert.match(invites,/body:JSON.stringify\(\{day,role,memberId:row.id,email:row.email,revision:review.revision\}\)/);
});
