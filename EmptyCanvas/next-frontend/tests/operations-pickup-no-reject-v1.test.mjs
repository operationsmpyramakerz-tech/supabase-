import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {operationsMatchesTab, operationsTabForType, operationsApprovalRowMatches} from "../lib/operations-remaining-status.mjs";
const read = p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const group=(handoffState,orderType="Request Products",stage=2,hasApproved=true)=>({orderType,stage,hasApproved,items:[{handoffState}],maintenance:orderType==="Request Maintenance"});
test("Pickup is fail-closed and strictly warehouse-ready for both product workspaces",()=>{
  for (const type of ["Request Products","Withdraw Products"]) {
    for (const state of [undefined,"","pending_accounts","preparing","review_pending","invalid","unavailable","collected","legacy","not_applicable"])
      assert.equal(operationsMatchesTab(group(state,type),"pickup"),false,state);
    assert.equal(operationsMatchesTab(group("ready",type),"pickup"),true);
    for(const stage of [3,4,5]) assert.equal(operationsMatchesTab(group("ready",type,stage),"pickup"),false);
    assert.equal(operationsMatchesTab(group("ready",type,2,false),"pickup"),false);
  }
  assert.equal(operationsMatchesTab(group("ready","Request Maintenance"),"pickup"),false);
  assert.equal(operationsMatchesTab(group(undefined,"Request Maintenance"),"approved"),true);
  assert.equal(operationsMatchesTab({...group(undefined),hasRejected:true},"rejected"),false);
  assert.equal(operationsApprovalRowMatches(2,"rejected","pickup"),false);
  assert.equal(operationsApprovalRowMatches(2,"approved","pickup"),true);
  assert.equal(operationsApprovalRowMatches(2,"rejected","rejected"),false);
  assert.equal(operationsTabForType("approved","requestproducts"),"pickup");
  assert.equal(operationsTabForType("approved","withdrawproducts"),"pickup");
  assert.equal(operationsTabForType("approved","requestmaintenance"),"approved");
});
test("Legacy Operations rejection requests fail before read or write; approve doesn't overwrite saved reason",async()=>{
  const source=read("lib/operations-orders-data.js");
  const start=source.indexOf("export async function updateOperationsApproval");
  const end=source.indexOf("/**",start);
  const patches=[];let reads=0;
  const error=(msg,status)=>Object.assign(new Error(msg),{status});
  const fn=vm.runInNewContext(source.slice(start,end).replace("export ","")+"\nupdateOperationsApproval",{
    ensureOperationsMutationAccess:()=>true,norm:x=>String(x??"").trim().toLowerCase(),text:x=>String(x??"").trim(),
    directOperationsMutationError:error,loadOperationRowsByIds:async()=>{reads++;return {clean:["1"],byId:new Map([["1",{}]])}},
    updateByIds:async(table,ids,patch)=>patches.push(JSON.parse(JSON.stringify(patch))),updateById:async()=>assert.fail("Unexpected fallback"),
    tableName:()=>"orders",invalidateLegacyOperationsCaches:async()=>{},
  });
  for(const decision of ["Rejected","Reject"," rejected "]) await assert.rejects(fn({decision,ids:["1"],rejectedReason:"old client"}),{status:400});
  assert.equal(reads,0);assert.equal(patches.length,0);
  const ok=await fn({decision:"Approved",ids:["1"],rejectedReason:"not trusted"});
  assert.equal(ok.ok,true);
  assert.deepEqual(patches,[{operations_approval:"Approved"}]);
});
test("Mutation API rejects old client payloads before calling the service",async()=>{
  const source=read("app/api/orders/operations/mutations-direct/route.js");
  const code=source.slice(source.indexOf("function noStore")).replace(/\bexport /g,"");
  const fn=vm.runInNewContext(code+"\nPOST",{
    NextResponse:{json:(payload,init)=>({payload,status:init.status})},
    getDirectAccountGate:async()=>assert.fail("Unauthenticated rejected action should stop before mutations"),
    updateOperationsApproval:async()=>assert.fail("Rejected action called service"),
  });
  for(const body of [{action:"approval",decision:"Rejected"},{action:"approval",decision:"Reject"},{action:"reject"},{action:"approval",decision:"REJECTED",rejectedReason:"old client"}]){
    const res=await fn({json:async()=>body});assert.equal(res.status,400);
  }
});
test("Only workflow-specific pages change; mobile tabs, stale pickup and receipt controls are guarded",()=>{
  const client=read("components/orders/OperationsOrdersClient.jsx"), modal=read("components/orders/OperationsOrdersHeavyModals.jsx");
  const tabs=client.slice(client.indexOf("const STATUS_TABS"),client.indexOf("const STATUS_COLORS"));
  assert.match(tabs, /key: "pickup", label: "Pickup"/);
  assert.doesNotMatch(tabs, /key: "approved"|key: "rejected"/);
  assert.match(client,/operationsTabForType\(params.get\("tab"\), type\)/);
  assert.match(client,/fresh: tab === "pickup"/);
  assert.match(client,/tab === "pickup" && !groupMatchesTab\(detail, "pickup"\)/);
  assert.match(modal,/tab === "pickup" && groupMatchesTab\(group, "pickup"\)/);
  assert.match(modal,/exemptReceipt = tab === "all"/);
  assert.match(modal,/pickupActionItems.map/);
  assert.doesNotMatch(modal,/Reject component|function RejectModal|onAction\("reject"/);
  assert.doesNotMatch(client,/decision: "Rejected"|key: "rejected", label:/);
  const registry=read("lib/feature-permissions-registry.js");
  assert.match(registry,/"key": "orders.operations.approve",\s*"label": "Approve"/);
  assert.match(registry,/"key": "orders.review.approve",\s*"label": "Approve \/ reject order"/);
});
