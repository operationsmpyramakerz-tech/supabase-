import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { featureAllowed } from "../lib/feature-permissions-registry.js";
import { eventCalendarSummary } from "../lib/events-read-policy.js";

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const executable = name => read(name).replace(/^import [\s\S]*?;\n/gm, "").replace(/^export /gm, "");
const id = "12345678-abcd-4234-8222-123456789abc";
const rsp = { json:(data,{status=200}={})=>({data,status}) };
const grant = { allowed:true, scope:"all" };
const fail = status => Object.assign(new Error("Denied"),{status});

test("direct calendar status keeps Calendar, Edit, action and record-scope gates; no signature or token", async () => {
  const keyConfirm="events.requests.workflow", keyCancel="events.requests.cancel";
  let hasCalendar=true, edit=true, scope=true, admin=false;
  let account={featureAccess:{mode:"enforced",grants:{"events.requests.view":grant,[keyConfirm]:grant,"events.calendar.view":grant}}};
  const saves=[], scopes=[];
  const run=vm.runInNewContext(executable("app/api/events/mutations-direct/route.js")+"\nPOST", {
    NextResponse:rsp,
    getDirectAccountGate:async ([page])=>page==="Event Calendar" && !hasCalendar ? {ok:false,status:403} : {ok:true,account},
    featureGate:(gate,key,options)=>gate.ok && !featureAllowed(gate.account,key,options) ? {ok:false,status:403} : gate,
    directPageMutationAccess:()=>edit, hasEventRequestsAdminAccess:()=>admin,
    assertEventRequestScope:async (_a,key,eventId)=>{scopes.push([key,eventId]); if(!scope) throw fail(403);},
    updateCalendarEventStatus:async (eventId,target,expected)=>{saves.push([eventId,target,expected]);return {id:eventId,status:target,isArchived:false,private:"not projected"};},
    after:()=>{}, console:{error:()=>{}}, eventsDataError:e=>e.message,
  });
  const call=(extra={},headers={})=>run(new Request("https://example.test/next/api/events/mutations-direct",{
    method:"POST", headers:{"Content-Type":"application/json",...headers}, body:JSON.stringify({
      action:"calendar-status",eventId:id,targetStatus:"in_progress",expectedStatus:"submitted",...extra,
    }),
  }));
  hasCalendar=false;assert.equal((await call()).status,403);hasCalendar=true;
  edit=false;assert.equal((await call()).status,403);edit=true;
  scope=false;assert.equal((await call()).status,403);scope=true;
  assert.equal((await call({targetStatus:"cancelled"})).status,403);
  assert.equal((await call({targetStatus:"completed"})).status,400);
  assert.equal((await call({},{"Sec-Fetch-Site":"cross-site"})).status,400);
  assert.equal(saves.length,0);
  const result=await call();
  assert.equal(result.status,200);
  assert.equal(JSON.stringify(result.data.event),JSON.stringify({id,status:"in_progress",isArchived:false}));
  account.featureAccess.grants[keyCancel]=grant;
  assert.equal((await call({targetStatus:"cancelled",expectedStatus:"in_progress"})).status,200);
  assert.deepEqual(saves,[[id,"in_progress","submitted"],[id,"cancelled","in_progress"]]);
  assert.deepEqual(scopes.at(-1),[keyCancel,id]);
  account={featureAccess:{mode:"legacy"}};
  assert.equal((await call()).status,403);
  admin=true;assert.equal((await call()).status,200);
});

test("status service rejects archived/stale changes and compares prior row in one status-only write", async () => {
  const code=read("lib/events-data.js").split("export async function updateCalendarEventStatus")[1].split("export async function cancelEventRequest")[0];
  let row={id,status:"submitted",is_archived:false}, concurrent=false;
  let patch;
  const run=vm.runInNewContext("async function run"+code+"\nrun",{
    uuid:x=>x===id?x:"", eventsTable:()=>"events",selectById:async ()=>row, bool:Boolean, normalizeStatus:x=>x,
    supabaseRequest:async (path,options)=>{patch=[path,options];return concurrent?[]:[{...row,...options.body}];},
    clearEventsCache:()=>{},serializeEvent:x=>x,URLSearchParams,encodeURIComponent,
  });
  await assert.rejects(run(id,"in_progress","in_progress"),e=>e.status===409);
  row.is_archived=true; await assert.rejects(run(id,"in_progress","submitted"),e=>e.status===409);
  assert.equal(patch,undefined);
  row.is_archived=false;
  concurrent=true; await assert.rejects(run(id,"in_progress","submitted"),e=>e.status===409);
  assert.match(patch[0],/status=eq\.submitted&is_archived=eq\.false/);
  assert.equal(JSON.stringify(patch[1].body),'{"status":"in_progress"}');
  concurrent=false; assert.equal((await run(id,"in_progress","submitted")).status,"in_progress");
});

test("creator lookup is event-scoped and never available via Calendar-only projection", async () => {
  let scoped=false, requestPermission=false, profileLookups=0;
  const event={id,requesterName:"Stored creator",createdByUserId:"member",contactPhone:"private"};
  const run=vm.runInNewContext(executable("app/api/events/[id]/route.js")+"\nGET",{
    NextResponse:rsp, getDirectAccountGate:async ([page])=>page==="Event Requests" && !requestPermission ? {ok:false,status:403} : {ok:true,account:{}},
    featureAllowed:()=>true,getEvent:async ()=>event,eventCalendarSummary,
    assertEventRequestScope:async ()=>{if(!scoped)throw fail(403);},eventsDataError:e=>e.message,console:{error:()=>{}},URL,
    getOrderCreatorPublicContact:async key=>{profileLookups++;assert.equal(key,"member");return {name:"Directory creator",position:"Coordinator"};},
  });
  const call=query=>run(new Request(`https://example.test/next/api/events/${id}?${query}`),{params:{id}});
  assert.equal((await call("view=calendar")).data.event.requesterName,undefined);
  assert.equal((await call("creator=1&view=calendar")).status,403);
  requestPermission=true;assert.equal((await call("creator=1")).status,403);
  assert.equal(profileLookups,0);
  scoped=true;const result=await call("creator=1");
  assert.equal(result.status,200);
  assert.equal(result.data.name,"Stored creator");
  assert.equal(result.data.profile.position,"Coordinator");
  assert.equal(result.data.event,undefined);
  delete event.createdByUserId;
  assert.equal((await call("creator=1")).data.profile,null);
  assert.equal(profileLookups,1);
});
