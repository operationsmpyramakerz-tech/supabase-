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
  assert.equal((await call({targetStatus:"invalid"})).status,400);
  assert.equal((await call({targetStatus:"completed",expectedStatus:"invalid"})).status,400);
  assert.equal((await call({},{"Sec-Fetch-Site":"cross-site"})).status,400);
  assert.equal(saves.length,0);
  const result=await call();
  assert.equal(result.status,200);
  assert.equal(JSON.stringify(result.data.event),JSON.stringify({id,status:"in_progress",isArchived:false}));
  assert.equal((await call({targetStatus:"completed",expectedStatus:"in_progress"})).status,200);
  assert.equal((await call({targetStatus:"completed",expectedStatus:"submitted"})).status,200);
  assert.equal((await call({targetStatus:"in_progress",expectedStatus:"cancelled"})).status,200);
  assert.equal((await call({targetStatus:"completed",expectedStatus:"cancelled"})).status,200);
  assert.deepEqual(scopes.at(-1),[keyConfirm,id]);
  account.featureAccess.grants[keyCancel]=grant;
  assert.equal((await call({targetStatus:"cancelled",expectedStatus:"in_progress"})).status,200);
  assert.deepEqual(saves,[[id,"in_progress","submitted"],[id,"completed","in_progress"],[id,"completed","submitted"],[id,"in_progress","cancelled"],[id,"completed","cancelled"],[id,"cancelled","in_progress"]]);
  assert.deepEqual(scopes.at(-1),[keyCancel,id]);
  delete account.featureAccess.grants[keyConfirm];
  assert.equal((await call({targetStatus:"completed",expectedStatus:"in_progress"})).status,403);
  assert.equal((await call({targetStatus:"in_progress",expectedStatus:"cancelled"})).status,403);
  assert.equal((await call({targetStatus:"completed",expectedStatus:"cancelled"})).status,403);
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
    clearEventsCache:()=>{},serializeEvent:x=>x,URLSearchParams,encodeURIComponent,eventHistoryActorHeaders:()=>({}),
  });
  await assert.rejects(run(id,"in_progress","in_progress"),e=>e.status===409);
  row.is_archived=true; await assert.rejects(run(id,"in_progress","submitted"),e=>e.status===409);
  assert.equal(patch,undefined);
  row.is_archived=false;
  concurrent=true; await assert.rejects(run(id,"in_progress","submitted"),e=>e.status===409);
  assert.match(patch[0],/status=eq\.submitted&is_archived=eq\.false/);
  assert.equal(JSON.stringify(patch[1].body),'{"status":"in_progress"}');
  concurrent=false; assert.equal((await run(id,"in_progress","submitted")).status,"in_progress");
  assert.equal((await run(id,"completed","submitted")).status,"completed");
  row.status="in_progress";
  assert.equal((await run(id,"completed","in_progress")).status,"completed");
  assert.match(patch[0],/status=eq\.in_progress/);
  row.status="completed";
  await assert.rejects(run(id,"completed","completed"),e=>e.status===409);
  await assert.rejects(run(id,"in_progress","completed"),e=>e.status===409);
  assert.equal((await run(id,"cancelled","completed")).status,"cancelled");
  row.deleted_at="2026-12-23";
  await assert.rejects(run(id,"cancelled","completed"),e=>e.status===404);
  row.deleted_at=null;
  assert.equal((await run(id,"cancelled","completed")).status,"cancelled");
  assert.match(patch[0],/deleted_at=is\.null/);
  row.status="cancelled";
  assert.equal((await run(id,"in_progress","cancelled")).status,"in_progress");
  assert.match(patch[0],/status=eq\.cancelled&is_archived=eq\.false/);
  assert.equal(JSON.stringify(patch[1].body),'{"status":"in_progress"}');
  assert.equal((await run(id,"completed","cancelled")).status,"completed");
  await assert.rejects(run(id,"cancelled","cancelled"),e=>e.status===409);
  await assert.rejects(run(id,"in_progress","submitted"),e=>e.status===409);
  row.is_archived=true;
  await assert.rejects(run(id,"in_progress","cancelled"),e=>e.status===409);
  row.is_archived=false;
  row.deleted_at="2026-12-23";
  await assert.rejects(run(id,"completed","cancelled"),e=>e.status===404);
  row.deleted_at=null;
  concurrent=true;
  await assert.rejects(run(id,"in_progress","cancelled"),e=>e.status===409);
});

test("creator lookup is event-scoped and never available via Calendar-only projection", async () => {
  let scoped=false, requestPermission=false, profileLookups=0;
  const event={id,requesterName:"Stored creator",createdByUserId:"member",contactPhone:"private"};
  const run=vm.runInNewContext(executable("app/api/events/[id]/route.js")+"\nGET",{
    NextResponse:rsp, getDirectAccountGate:async ([page])=>page==="Event Requests" && !requestPermission ? {ok:false,status:403} : {ok:true,account:{}},
    featureAllowed:()=>true,getEvent:async ()=>event,eventCalendarSummary,
    assertEventRequestScope:async ()=>{if(!scoped)throw fail(403);},eventsDataError:e=>e.message,console:{error:()=>{}},URL,
    getEventCreatorPublicContact:async ({memberId,requesterName})=>{profileLookups++;assert.equal(requesterName,"Stored creator");return memberId === "member" ? {name:"Directory creator",position:"Coordinator"} : null;},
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
  assert.equal(profileLookups,2);
});

test("event creator only uses an exact legacy name without an ID; optional columns don't blank profile", async () => {
  const source=read("lib/team-members-service.js").split("export async function getOrderCreatorPublicContact")[1].split("function normalizePublicProfileKey")[0];
  const row={id:"member",name:"Stored creator",department:"Operations",position:"Coordinator",email:"creator@example.test",
    phone_number:"1000000000",profile_picture_url:"https://example.test/profile.png",files_media:["private"],password:"secret"};
  const projections=[];
  let matches=[{id:row.id,name:row.name}];
  const fn=vm.runInNewContext("async function getOrderCreatorPublicContact"+source.replace(/^export /gm,"")+"\ngetEventCreatorPublicContact",{
    teamMembersTable:()=>"team_members", text:x=>String(x??"").trim(), extractUrl:x=>x||"",
    valueFor:(record,aliases)=>record[aliases.find(alias=>Object.hasOwn(record,alias))],
    select:async (_table,query)=>{assert.equal(query.name,"eq.Stored creator");assert.equal(query.limit,"2");return matches;},
    selectById:async (_table,id,{select})=>{
      projections.push(select);
      if(id!==row.id) return null;
      const fields=select.split(",");
      if(fields.some(field=>!Object.hasOwn(row,field))) throw Object.assign(new Error("No column"),{details:{code:"42703"}});
      return Object.fromEntries(fields.map(key=>[key,row[key]]));
    },
  });
  const details=await fn({memberId:row.id,requesterName:"Different name"});
  assert.equal(details.department,row.department);
  assert.equal(details.position,row.position);
  assert.equal(details.email,row.email);
  assert.equal(details.phone,row.phone_number);
  assert.equal(details.photoUrl,row.profile_picture_url);
  assert.equal(details.files_media,undefined);
  assert.equal(details.password,undefined);
  assert.equal((await fn({requesterName:row.name})).name,row.name);
  matches.push({id:"another",name:row.name});
  assert.equal(await fn({requesterName:row.name}),null);
  matches=[{id:row.id,name:"Stored creator more"}];
  assert.equal(await fn({requesterName:row.name}),null);
  assert.equal(await fn({memberId:"unknown",requesterName:row.name}),null);
  assert.ok(projections.every(p=>!p.includes("*")&&!p.includes("password")&&!p.includes("files")));
});

test("Creator button matches the circular dark Orders button without removing keyboard access", () => {
  const css=read("public/css/events-month-calendar-v1.css");
  assert.match(css,/event-ticket-creator \{[^}]*border-radius:50%; color:#fff; background:#0b1223/);
  assert.match(css,/event-ticket-creator\[aria-expanded="true"\]/);
  assert.match(read("components/events/EventsCalendarClient.jsx"),/aria-haspopup="dialog" aria-expanded=\{creatorOpen\}/);
});
