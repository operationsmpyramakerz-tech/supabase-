import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {validateEventCreation,eventGovernorateValue,OTHER_EVENT_OPTION,OTHER_GOVERNORATE_OPTION} from "../lib/event-create-required.mjs";
const valid={eventName:"Tech workshop",eventType:"tech_day",eventStartDate:"2026-12-29T09:00:00Z",eventEndDate:"2026-12-29T15:00:00Z",organizationName:"Test school",governorate:"Cairo",locationUrl:"https://maps.app.goo.gl/test",contactPerson:"Test person",contactPhone:"01012345678",contactEmail:"school@example.test",expectedAttendees:120,audience:"Grade 5"};
const map = v=>v.startsWith("https://maps.app.goo.gl/");
test("every displayed Add Event field except contact email is required",()=>{
 assert.equal(validateEventCreation(valid,map),null);
 assert.equal(validateEventCreation({...valid,expectedAttendees:0},map),null);
 for (const field of Object.keys(valid).filter(key=>key!=="contactEmail")) {
  assert.equal(validateEventCreation({...valid,[field]:" "},map)?.field,field);
 }
});
test("Contact Email is optional but is validated when provided",()=>{
 const {contactEmail,...withoutEmail}=valid;
 for(const body of [withoutEmail,{...valid,contactEmail:""},{...valid,contactEmail:"  "},{...valid,contactEmail:null},{...withoutEmail,contact_email:"email@example.com"}]) assert.equal(validateEventCreation(body,map),null);
 assert.equal(validateEventCreation({...valid,contactEmail:"bad"},map)?.field,"contactEmail");
 assert.equal(validateEventCreation({...withoutEmail,contact_email:"bad"},map)?.field,"contactEmail");
 assert.equal(validateEventCreation({...valid,contactEmail:"a".repeat(200)+"@a.com"},map)?.field,"contactEmail");
});
test("custom governorate uses its real name, dates and contact details are checked",()=>{
 const governorate=eventGovernorateValue(OTHER_GOVERNORATE_OPTION,"  New area  ");
 assert.equal(governorate,"New area");
 assert.equal(validateEventCreation({...valid,governorate},map),null);
 for(const [field,value] of [["governorate",OTHER_GOVERNORATE_OPTION],["eventEndDate","2026-12-28"],["locationUrl","https://example.com"],["contactEmail","bad"],["contactPhone","abc"],["expectedAttendees",-1],["expectedAttendees",3.5]])assert.equal(validateEventCreation({...valid,[field]:value},map)?.field,field);
});
test("server checks creation before saving; existing event editing is preserved",()=>{
 const data=readFileSync(new URL("../lib/events-data.js",import.meta.url),"utf8");
 assert.match(data,/if \(!existing\) \{\s*const issue = validateEventCreation/);
 assert.doesNotMatch(data,/GOVERNORATES\.includes\(governorate\)/);
 const form=readFileSync(new URL("../components/events/EventRequestFormClient.jsx",import.meta.url),"utf8");
 assert.match(form,/canManageTypes \? \[\{value:OTHER_EVENT_OPTION,label:"Other"/);
 assert.match(form,/onManage && !option.special/);
 assert.match(form,/eventTypeCode = customTypeOpen \? await saveCustomType/);
 assert.match(form,/payload: payload\(eventTypeCode\)/);
 assert.match(form,/governorate: governorateLabel/);
 assert.doesNotMatch(form,/<span>Add Type<\/span>|select aria-label="Governorate"/);
 assert.match(form,/<Field label="Contact Email" wide field="contactEmail" invalidField=\{invalidField\}><input type="email"/);

});
test("actual server row writer persists custom governorate without transport and rejects incomplete new record",async()=>{
 const data=readFileSync(new URL("../lib/events-data.js",import.meta.url),"utf8");
 const section=(from,to)=>data.slice(data.indexOf(from), data.indexOf(to,data.indexOf(from)));
 const write=new Function("validateEventCreation","resolveEventType","normalizeProjects","resolveComponentRows","workingCost","governorateTransportQuote","accountName","accountMemberId",`
  ${section("function text(value","function typeCode(")}
  ${section("function eventDateTime(","function governorateKey(")}
  ${section("async function eventWriteRow(","export async function createEventRequest(")}
  return eventWriteRow;
 `)(validateEventCreation,async()=>({code:"custom_open_day",label:"Open Day"}),()=>[],async()=>[],()=>0,()=>assert.fail("transport must remain deferred"),()=>"Test user",()=>"test");
 const record=await write({...valid,eventType:"custom_open_day",governorate:"New area"},{},{basicOnly:true});
 assert.equal(record.governorate,"New area");assert.equal(record.event_type,"custom_open_day");assert.equal(record.event_type_custom,"Open Day");assert.equal(record.transport_calculation,"pending");
 assert.equal(record.contact_email,valid.contactEmail);assert.equal(record.expected_attendees,120);
 for (const key of Object.keys(valid).filter(key=>key!=="contactEmail")) await assert.rejects(write({...valid,[key]:""},{},{basicOnly:true}),{status:400});
 const {contactEmail,...withoutEmail}=valid;
 for(const body of [withoutEmail,{...valid,contactEmail:""},{...valid,contactEmail:"" ,contact_email:"invalid"}]) assert.equal((await write(body,{},{basicOnly:true})).contact_email,null);
 assert.equal((await write({...withoutEmail,contact_email:"new@example.com"},{},{basicOnly:true})).contact_email,"new@example.com");
 await assert.rejects(write({...valid,contactEmail:"invalid"},{},{basicOnly:true}),{status:400});
 const legacy=await write({eventName:"Legacy",eventType:"tech_day",eventStartDate:valid.eventStartDate},{},{allowDeferred:true,existing:{id:"old"}});
 assert.equal(legacy.event_name,"Legacy");assert.equal(legacy.contact_email,null);
});
test("Other edits in the dropdown itself and sheet footer has its own stacking layer",()=>{
 const form=readFileSync(new URL("../components/events/EventRequestFormClient.jsx",import.meta.url),"utf8");
 const css=readFileSync(new URL("../public/css/event-request-wizard.css",import.meta.url),"utf8");
 assert.match(form,/editingCustom && !open \? <div className="events-modern-select__trigger event-inline-other-trigger"/);
 assert.match(form,/open && editingCustom && option.special \? <div className="events-modern-select__option is-selected event-inline-other-row"/);
 assert.doesNotMatch(form,/<Field label="(?:New event type|Governorate name)"/);
 assert.match(form,/customInput=\{\{label:"New event type"/);
 assert.match(form,/customInput=\{\{label:"Governorate name"/);
 assert.match(css,/\.event-create-sheet \.event-wizard\.next-event-form-page \.next-event-form-section \{\s*isolation:isolate; z-index:0/);
 assert.match(css,/\.event-create-sheet \.event-wizard-actions \{ z-index:1000; isolation:isolate/);
});
