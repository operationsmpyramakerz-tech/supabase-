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
  assert.match(component,/showCoverage && <DetailPanel title="Staffing Readiness"/);
  assert.match(component,/aria-label="Refresh coverage".*onClick=\{overallCoverage.refresh\}/);
  assert.match(component,/onStations=\{openStationsDay\}/);
  assert.match(component,/canExport && <a aria-label="Download PDF"/);
  assert.match(component,/canShowHistory && <button/);
  assert.match(component,/canUpdateStatus && <div className="event-status-picker-anchor"/);
  assert.match(component,/!event.isArchived && canEdit/);
});

test('redesign styles load last in their own small stylesheet, compatible with the Update Center limit',()=>{
  const page=read('app/events-calendar/page.jsx');
  assert.match(page,/event-details-redesign-v1\.css\?v=20261229"\]}/);
  const css=read('public/css/event-details-redesign-v1.css');
  assert.match(css,/event-overview-summary/);
  assert.ok(Buffer.byteLength(css,'utf8') < 256*1024);
  assert.doesNotMatch(read('public/css/events.css'),/Event Details 2026-12-29/);
});
