import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { eventHistoryActorHeaders,eventHistoryEntries } from "../lib/event-history-policy.mjs";
const read = p => readFileSync(new URL(`../${p}`,import.meta.url),"utf8");

test("verified actor fields round-trip Arabic and don't accept arbitrary IDs", () => {
  const id="12345678-0000-4000-8000-123456789abc";
  const headers=eventHistoryActorHeaders({teamMemberId:id,name:"عبدالله السيد",password:"not logged"});
  assert.equal(headers["x-erp-event-actor-id"],id);
  assert.ok(/^[\x20-\x7e]+$/.test(headers["x-erp-event-actor-name"]));
  assert.deepEqual(Object.keys(headers),["x-erp-event-actor-id","x-erp-event-actor-name"]);
  const rows=[{ id:3, action:"edited", actor_name_encoded:headers["x-erp-event-actor-name"] }];
  const data=eventHistoryEntries(rows,{createdAt:"2026-12-16",requesterName:"Creator",status:"in_progress"});
  assert.deepEqual(data.map(row=>[row.action,row.actor]),[["edited","عبدالله السيد"],["created","Creator"]]);
  assert.equal(data[1].toStatus,undefined);
  assert.equal(eventHistoryEntries([{...rows[0],action:"created"}],{createdAt:"2026-12-16"}).length,1);
  assert.equal(eventHistoryEntries(rows,{createdAt:"2026-12-16"},1).length,1);
  assert.deepEqual(eventHistoryActorHeaders({id:"not-an-id",name:"Person"}),{});
});

test("history is gated by Event Requests view and exact event scope even with calendar query", async () => {
  const src=read("app/api/events/[id]/route.js").replace(/^import [\s\S]*?;\n/gm,"").replace(/^export /gm,"");
  let canView=true, canRead=true, count=0;
  const run=vm.runInNewContext(src+"\nGET",{
    NextResponse:{json:(data,{status=200}={})=>({data,status})},
    getDirectAccountGate:async ([page])=>({ok:page==="Event Requests"&&canView,status:403,account:{}}),
    featureAllowed:()=>true,
    getEvent:async id=>({id,private:"not exposed"}),
    assertEventRequestScope:async (_a,key,event)=>{assert.equal(key,"events.requests.view");assert.equal(event.id,"fixture");if(!canRead)throw Object.assign(new Error("Out of scope"),{status:403});},
    readEventHistory:async ()=>{count++;return {available:true,entries:[]};},
    console:{error(){}},eventsDataError:e=>e.message,URL,
  });
  const call=()=>run(new Request("https://example.test/next/api/events/fixture?history=1&view=calendar"),{params:{id:"fixture"}});
  canView=false;assert.equal((await call()).status,403);
  canView=true;canRead=false;assert.equal((await call()).status,403);
  assert.equal(count,0);
  canRead=true;const result=await call();
  assert.equal(result.status,200);assert.equal(result.data.event,undefined);assert.equal(count,1);
});
