import { test } from "node:test";
import assert from "node:assert/strict";
import { readStationPlan } from "../lib/event-station-planning.mjs";
const draft = { day:"2026-12-17", start:"09:00", end:"15:00", quantity:1, workingCost:50.125, counts:{ instructor:2, usher:1, organizer:0 } };
test("station plan keeps positive counts across roles and rounds one project cost", () => {
 assert.deepEqual(readStationPlan(draft), { day:draft.day,start:draft.start,end:draft.end,quantity:1,workingCost:50.13,needs:[{role:"instructor",needed:2},{role:"usher",needed:1}] });
});
test("no empty, fractional, unknown, negative or out-of-range requirements", () => {
 for(const counts of [{},{instructor:0},{instructor:-1},{instructor:2.5},{instructor:101},{instructor:"2"},{admin:1},[]])
   assert.throws(() => readStationPlan({...draft,counts}),{status:400});
 for(const part of [{start:"15:00"},{day:"2026-02-30"},{end:"24:00"},{quantity:0},{workingCost:-1}])
   assert.throws(() => readStationPlan({...draft,...part}),{status:400});
});
test("General Team is independent of project quantity, budget and instructor targets", () => {
 assert.throws(() => readStationPlan(draft,{general:true}),{status:400});
 assert.deepEqual(readStationPlan({...draft,counts:{usher:2,organizer:1}},{general:true}).needs,[{role:"usher",needed:2},{role:"organizer",needed:1}]);
});

import vm from "node:vm";
import { readFileSync } from "node:fs";
import { validStaffingDay } from "../lib/event-staffing.mjs";
const source = path => readFileSync(new URL("../"+path, import.meta.url),"utf8");
const componentId = "12345678-abcd-4234-8222-123456789abc";
test("station endpoint enforces Calendar staffing, request-edit scope, password, and active catalogue", async () => {
  let grant=true, calendarEdit=true, inScope=true, componentActive=true, admin=false, rpcWrites=[];
  const scopeChecks = [];
  const code = source("app/api/events/[id]/staffing/route.js").replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
  const post = vm.runInNewContext(code+"\nPOST", {
    NextResponse: { json: (payload,{status}) => ({payload,status}) },
    getDirectAccountGate: async ([page]) => ({ ok:true, memberId:"fixture", account:{page} }),
    featureGate: (_,key) => ({ ok:key !== "events.team.attendance_manage" || grant, status:403 }),
    directPageMutationAccess: a => a.page !== "Event Calendar" || calendarEdit,
    hasEventRequestsAdminAccess: () => admin,
    assertEventRequestScope: async (_a,key) => { scopeChecks.push(key); if (!inScope) throw Object.assign(new Error("out of scope"),{status:403}); },
    verifySharedAdminPasswordDirect: async p => p==="valid",
    listEventComponents: async () => [{id:componentId,name:"3D Printer",isActive:componentActive,category:"project"}],
    getEvent: async id => ({id,eventStartDate:"2026-12-17T00:00Z",eventEndDate:"2026-12-19T00:00Z",status:"submitted"}),
    rpc: async (name,data) => { rpcWrites.push({name,data});return {projectAdded:true}; },
    readStationPlan, validStaffingDay, URL,
  });
  const call = (body={},headers={}) => post(new Request("https://example.test/api/events/any/staffing",{
    method:"POST", headers:{"Content-Type":"application/json",...headers}, body:JSON.stringify({action:"station-plan",day:draft.day,payload:{...draft,componentId},...body}),
  }),{params:{id:"event-fixture"}});
  grant=false;assert.equal((await call()).status,403);grant=true;
  calendarEdit=false;assert.equal((await call()).status,403);calendarEdit=true;
  assert.equal((await call({},{"sec-fetch-site":"cross-site"})).status,400);
  inScope=false;assert.equal((await call()).status,403);inScope=true;
  assert.equal((await call()).status,403);
  assert.equal((await call({authorizationPassword:"wrong"})).status,403);
  componentActive=false;assert.equal((await call({authorizationPassword:"valid"})).status,400);componentActive=true;
  assert.equal(rpcWrites.length,0);
  assert.equal((await call({authorizationPassword:"valid"})).status,200);
  assert.ok(scopeChecks.includes("events.requests.view") && scopeChecks.includes("events.requests.edit"));
  assert.equal(rpcWrites[0].name,"erp_event_station_plan_v1");
  assert.equal(rpcWrites[0].data.p_project.title,"3D Printer");
  admin=true;assert.equal((await call()).status,200);
  inScope=false;
  assert.equal((await call({action:"general-team-plan",payload:{...draft,counts:{organizer:1}}})).status,200);
  assert.equal(rpcWrites.at(-1).data.p_project,null);
});
