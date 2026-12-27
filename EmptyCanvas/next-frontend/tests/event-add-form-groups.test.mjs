import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
const read = file=>readFileSync(new URL("../"+file,import.meta.url),"utf8");
const form=read("components/events/EventRequestFormClient.jsx");
const css=read("public/css/event-request-wizard.css");
const firstStep=form.slice(form.indexOf('{step === 0 ? <>'),form.indexOf('{step === 1 ? <>'));
const review=form.slice(form.indexOf('{step === 3 ? <>'),form.indexOf('{error ? <div className="events-form-error'));
test("Add form and review group expected attendees with the audience; Edit is unchanged",()=>{
  const basic=firstStep.slice(firstStep.indexOf('title="Basic Information"'),firstStep.indexOf('title="Organization & Contacts"'));
  const target=firstStep.slice(firstStep.indexOf('title="Target Audience"'));
  assert.match(basic,/\{!basicOnly \? <Field label="Expected Attendees"/);
  assert.match(target,/\{basicOnly \? <Field label="Expected Attendees" wide/);
  assert.match(target,/label="Audience Profile"/);
  assert.match(review,/title="Target Audience"[\s\S]*?\["Expected Attendees", form.expectedAttendees\][\s\S]*?\["Audience Profile", form.audience\]/);
  assert.match(form,/expectedAttendees: number\(form.expectedAttendees\)/);
  assert.match(form,/audience: text\(form.audience\)/);
});
test("Remove create-only explanations without removing required-field and failure feedback",()=>{
  assert.doesNotMatch(form,/Create an event request for confirmation\.|Add stations and their staffing, logistics, and media after saving the event\./);
  assert.match(form,/\{!basicOnly \? <div className="event-wizard-review-notice"/);
  assert.match(form,/role="alert">\{error\}/);
  assert.match(form,/Enter the event name, organization and start date\./);
  assert.match(form,/Schedule notice/);
});
test("Frame rules only scope to Add Event and both routes load the new stylesheet version",()=>{
  assert.match(css,/\.event-wizard.next-event-form-page.event-wizard--add \.next-event-form-section\s*\{[\s\S]*?border: 1\.5px solid var\(--wizard-section-frame\)/);
  assert.match(css,/\.event-wizard.next-event-form-page.event-wizard--add \.next-event-form\s*\{[\s\S]*?grid-auto-rows: max-content/);
  for(const path of ["app/events/new/page.jsx","app/events-calendar/page.jsx"])assert.match(read(path),/event-request-wizard\.css\?v=event-required-other-20261227/);
});
