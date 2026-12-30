import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {eventClockParts,eventClock24,formatEventClock,formatEventDateTime,formatEventDateRange} from "../lib/event-time-display.cjs";
import {dayInviteDetails} from "../lib/event-day-invitation.mjs";
import {eventTicketDates} from "../lib/event-ticket.mjs";
const source = p => readFileSync(new URL("../" + p, import.meta.url),"utf8");

test("AM/PM round trips every minute without changing stored 24-hour values",()=>{
  for(let h=0;h<24;h++)for(let m=0;m<60;m++){
    const value=`${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}`;
    const p=eventClockParts(value);
    assert.equal(eventClock24(p.hour,p.minute,p.period),value);
  }
  assert.equal(formatEventClock("00:00"),"12:00 AM");
  assert.equal(formatEventClock("12:00"),"12:00 PM");
  assert.equal(formatEventClock("15:48"),"3:48 PM");
  assert.equal(formatEventClock("23:59:00"),"11:59 PM");
  assert.equal(formatEventClock("24:00"),"—");
  assert.equal(eventClock24("0","00","AM"),"");
});
test("Cairo winter and summer display with the correct local date and time",()=>{
  assert.match(formatEventDateTime("2027-01-20T06:00:00Z"),/20 Jan 2027, 8:00 AM/);
  assert.match(formatEventDateTime("2027-07-20T06:00:00Z"),/20 Jul 2027, 9:00 AM/);
  assert.match(formatEventDateTime("2027-01-20T22:00:00Z"),/21 Jan 2027, 12:00 AM/);
  assert.equal(formatEventDateTime("bad"),"—");
});
test("same day and across midnight ranges remain unambiguous",()=>{
  assert.equal(formatEventDateRange({eventStartDate:"2027-01-20T06:00:00Z",eventEndDate:"2027-01-20T12:00:00Z"}),"20 Jan 2027, 8:00 AM – 2:00 PM");
  assert.equal(formatEventDateRange({eventStartDate:"2027-01-20T21:30:00Z",eventEndDate:"2027-01-20T22:30:00Z"}),"20 Jan 2027, 11:30 PM – 21 Jan 2027, 12:30 AM");
});
test("calendar sort and public invitation slots retain raw machine times",()=>{
  const event={eventStartDate:"2027-01-20T13:48:00Z",eventEndDate:"2027-01-20T14:48:00Z"};
  assert.equal(eventTicketDates(event).time,"15:48");
  const details=dayInviteDetails(event,"2027-01-20",{slots:[{start:"15:48",end:"16:48",stations:[]}]});
  assert.equal(details.slots[0].start,"15:48");
  assert.equal(details.slots[0].end,"16:48");
  assert.match(details.starts,/3:48 PM/);
});
test("stations and agenda no longer show instructional descriptions, preserve actions and data",()=>{
  const d=source("components/events/EventsDialogs.jsx");
  assert.doesNotMatch(d,/className="event-project-copy"/);
  assert.match(d,/Required qty\./);
  assert.match(d,/EventStationMembers/);
  const a=source("components/events/EventAgenda.jsx");
  assert.doesNotMatch(a,/Set the time once|Earlier shift targets are still saved/);
  assert.match(a,/Stop legacy requests/);
  assert.match(a,/role="alert"/);
  assert.match(a,/start:entry.start,end:entry.end/);
  assert.match(a,/formatEventClock\(slot.start\)/);
});
test("time editor and history are scoped to events, no global order change",()=>{
  const form=source("components/events/EventRequestFormClient.jsx");
  assert.match(form,/EventDateTime12Input label="Start"/);
  assert.match(form,/EventDateTime12Input label="End"/);
  assert.doesNotMatch(form,/type="datetime-local"/);
  const history=source("components/orders/OrderHistoryTimeline.jsx");
  assert.match(history,/hour12: false/);assert.match(history,/formatTime = value => timeFormat.format\(value\)/);
  assert.match(source("components/events/EventHistoryDialog.jsx"),/hour12:true/);
});
