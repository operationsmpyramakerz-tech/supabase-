import {test} from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {validStaffingDay} from "../lib/event-staffing.mjs";
import {coverageForDay,coverageShifts} from "../lib/event-staffing-shifts.mjs";

test("Agenda has scoped read/edit permissions, validates request and writes only once",async()=>{
 const pathname="/api/events/fixture/staffing";
 const source=readFileSync(new URL("../app"+pathname.replace("/fixture/","/[id]/")+"/route.js",import.meta.url),"utf8");
 const code=source.replace(/^import .*;\n/gm,"").replace(/^export /gm,"");
 const calls=[], scopes=[], denied=new Set();
 let inScope=true, pageEdit=true, status="submitted";
 const {GET,POST}=vm.runInNewContext(code+"\n({GET,POST})",{
  NextResponse:{json:(payload,{status})=>({payload,status})},
  getDirectAccountGate:async ([page])=>({ok:true,memberId:"tester",account:{page}}),
  featureGate:(_,key)=>({ok:!denied.has(key),status:403}),
  directPageMutationAccess: a=>a.page!=="Event Requests"||pageEdit,
  assertEventRequestScope:async (_a,key)=>{scopes.push(key);if(!inScope)throw Object.assign(new Error("out of scope"),{status:403});},
  getEvent: async id=>({id,status,eventStartDate:"2026-12-17T00:00Z",eventEndDate:"2026-12-19T00:00Z"}),
  rpc:async(name,args)=>{calls.push({name,args});return {slots:[]};},
  validStaffingDay,URL,
 });
 const day="2026-12-17",params={id:"fixture"};
 const read=(d=day)=>GET(new Request(`https://example.test${pathname}?agenda=1&day=${d}`),{params});
 const post=(fetchSite="same-origin")=>POST(new Request(`https://example.test${pathname}`,{
   method:"POST",headers:{"Content-Type":"application/json","Sec-Fetch-Site":fetchSite},
   body:JSON.stringify({day,action:"agenda-save",payload:{start:"09:00",end:"11:00",stations:[]}}),
 }),{params});
 assert.equal((await read("2026-12-20")).status,400);
 denied.add("events.team.view");assert.equal((await read()).status,403);denied.clear();
 denied.add("events.requests.view");assert.equal((await read()).status,403);denied.clear();
 inScope=false;assert.equal((await read()).status,403);inScope=true;
 assert.equal(calls.length,0);
 assert.equal((await read()).status,200);
 denied.add("events.requests.edit");assert.equal((await post()).status,403);denied.clear();
 denied.add("events.team.attendance_manage");assert.equal((await post()).status,403);denied.clear();
 pageEdit=false;assert.equal((await post()).status,403);pageEdit=true;
 status="cancelled";assert.equal((await post()).status,409);status="submitted";
 assert.equal((await post("cross-site")).status,400);
 assert.equal(calls.length,1);
 assert.equal((await post()).status,200);
 assert.deepEqual(calls.map(call=>call.name),["erp_event_agenda_read_v1","erp_event_agenda_write_v1"]);
 assert.ok(scopes.includes("events.requests.view") && scopes.includes("events.requests.edit"));
 assert.equal(calls[1].args.p_action,"save");
});

test("Agenda ownership goes with each role to Staffing and station details",()=>{
 const content={role:"instructor",station:"Robotics",starts_at:"09:00",ends_at:"10:00",needed:2,agenda_slot_id:"slot-1"};
 assert.equal(coverageShifts([content],[],"instructor")[0].agendaSlotId,"slot-1");
 assert.equal(coverageForDay([content],[],["instructor"])[0].agendaSlotId,"slot-1");
 assert.equal(coverageForDay([{...content,agenda_slot_id:null}],[],["instructor"])[0].agendaSlotId,undefined);
});
