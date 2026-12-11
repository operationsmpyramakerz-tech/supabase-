import assert from "node:assert/strict";
import test from "node:test";
import { classifyCurrentOrder, CURRENT_ORDER_TABS, normalizeCurrentOrderTab } from "../lib/current-order-stage.mjs";
import { myOrderFilters } from "../lib/my-order-pages.mjs";

const request = (status, rest = {}) => ({ status, orderType:"Request Products", quantity: 5, quantityRemaining: 5, ...rest });
const withStage = (state, rest = {}) => request("In progress", { svApproval:"Approved", currentStageSnapshot:{state}, ...rest });
const stage = (...rows) => classifyCurrentOrder(rows);
test("five tabs, with stable keys and legacy URLs", () => {
  assert.deepEqual(CURRENT_ORDER_TABS.map(t => t.label), ["Pending Approval", "In Progress", "Done", "Rejected", "Archive"]);
  assert.deepEqual(myOrderFilters({tab:"arrived",q:" ORD-108 "}),{tab:"done",query:"ORD-108"});
  assert.equal(normalizeCurrentOrderTab("under-supervision"),"pending-approval");
  assert.equal(normalizeCurrentOrderTab("archive"),"archive");
  assert.deepEqual(CURRENT_ORDER_TABS.map(t => t.key), ["pending-approval", "in-progress", "done", "rejected", "archive"]);
});
test("Accounts is pending even if Orders Review already wrote In progress", () => {
  assert.equal(stage(request("Under Supervision")).label,"Under Review");
  assert.equal(stage(withStage("pending_accounts")).tab,"pending-approval");
  assert.equal(stage(withStage("pending_accounts")).label,"Awaiting Accounts");
  assert.equal(stage(withStage("unavailable")).label,"Approval Status Unavailable");
  assert.equal(stage(withStage("preparing")).label,"Preparing in Warehouse");
  assert.equal(stage(withStage("ready")).label,"Ready for Pickup");
  assert.equal(stage(withStage("collected")).label,"Shipping");
});
test("Procurement is a card stage, never final fulfillment", () => {
  const row = (state, procurement) => withStage(state, {currentStageSnapshot:{state, procurement}});
  assert.equal(stage(row("preparing", "waiting")).label,"Awaiting Purchase");
  assert.equal(stage(row("ready", "incoming")).label,"Purchased · Awaiting Warehouse");
  assert.equal(stage(row("ready", "incoming")).tab,"in-progress");
});
test("partial delivery stays in progress; Operations pickup does not count as delivered", () => {
  const delivered = request("Arrived",{ quantity:2, quantityRemaining:0, quantityReceived:2, currentStageSnapshot:{state:"preparing"} });
  const pending = request("In progress",{ quantity:3, quantityRemaining:3 });
  assert.deepEqual(stage(delivered,pending),{
    tab:"in-progress",label:"Partially Delivered",tone:"pending",detail:"Preparing in Warehouse",delivered:2,total:5,
  });
  assert.equal(stage(request("Arrived",{quantityRemaining:3,quantityReceived:2})).tab,"in-progress");
  assert.equal(stage(request("Shipped",{quantityRemaining:0,quantityReceived:5})).label,"Shipping");
  assert.equal(stage(delivered,{...pending,status:"Arrived",quantityRemaining:0}).tab,"done");
});
test("rejection and archive are whole-order exceptions; neither hides remaining valid components", () => {
  const rejected = request("In progress",{svApproval:"Rejected",currentStageSnapshot:{state:"ready"}});
  assert.equal(stage(rejected).tab,"rejected");
  assert.equal(stage(rejected,request("In progress")).label,"Ready for Pickup");
  assert.equal(stage(request("Archive")).tab,"archive");
  assert.equal(stage(request("Archive"),request("Under Supervision")).tab,"pending-approval");
});
test("Withdrawal and Maintenance use their own workflows", () => {
  const w = state => ({...withStage(state), orderType:"Withdraw Products"});
  const m = status => ({...withStage("not_applicable"), orderType:"Request Maintenance", status});
  assert.equal(stage(w("withdrawal_pickup")).label,"Awaiting Operations Pickup");
  assert.equal(stage(w("withdrawal_receiving")).label,"Awaiting Warehouse Receipt");
  assert.equal(stage(w("withdrawal_received")).tab,"in-progress");
  assert.equal(stage(w("withdrawal_closed")).tab,"done");
  assert.equal(stage({...m("Under Supervision"),svApproval:null}).tab,"pending-approval");
  assert.equal(stage(m("In progress")).label,"Maintenance in Progress");
  assert.equal(stage(m("Shipped")).label,"Ready for Delivery");
  assert.equal(stage(m("Arrived")).tab,"done");
});

test("pagination filters whole groups after ownership checks and before returning a page", async () => {
  const { readFile } = await import("node:fs/promises");
  const code = await readFile(new URL("../lib/current-orders-data.js", import.meta.url), "utf8");
  const start = code.indexOf("function fallbackStage(");
  const end = code.indexOf("function groupSearchText(", start);
  const a = code.indexOf("export async function loadCurrentOrdersPage(");
  const b = code.indexOf("export async function loadCurrentOrdersInitialPage(", a);
  const groups = new Map([
    [103,[request("Arrived",{quantity:2,quantityRemaining:0}),request("In progress",{quantity:3,quantityRemaining:3})]],
    [102,[request("Arrived",{quantityRemaining:0})]],
    [101,[request("In progress",{svApproval:"Approved"})]],
    // 100 intentionally absent: ownership checks removed the group entirely.
  ]);
  const calls = [];
  const dependencies = {
    PAGE_LIMIT:36, isSupabaseConfigured:()=>true, accountUsername:()=> "fixture",
    resolveOrderScope:async()=>({}), pageLimit:n=>n, pageCursor:n=>n,
    searchLogic:()=>null, logicalParams:()=>({}), candidateNumbers:async()=>({ numbers:[103,102,101,100], hasMore:false }),
    consumeOrderSummaryWindows: async ({numbers,consumeRows})=>consumeRows({numbers,rows:[]}),
    groupRows:()=>new Map(groups), orderTypeKey:s=>s.toLowerCase().replaceAll(" ",""),
    classifyCurrentOrder, normalizeCurrentOrderTab, text:s=>s,
    rpc:async (name,{p_numbers})=>{
      calls.push(p_numbers);
      return {"103":{state:"preparing"},"102":{state:"collected"},"101":{state:"pending_accounts"}};
    },
  };
  const load = new Function(...Object.keys(dependencies), code.slice(start,end)
    + code.slice(a,b).replace("export async","async") + "\nreturn loadCurrentOrdersPage;")(...Object.values(dependencies));
  const pending = await load({type:"requestproducts",tab:"pending-approval"});
  assert.equal(pending.pageInfo.groupCount,1);
  assert.equal(pending.items[0].currentStageSnapshot.state,"pending_accounts");
  const current = await load({type:"requestproducts",tab:"in-progress"});
  assert.equal(current.pageInfo.groupCount,1);
  assert.equal(current.items.length,2);
  const done = await load({type:"requestproducts",tab:"done"});
  assert.equal(done.pageInfo.groupCount,1);
  assert.equal(done.items[0].currentStageSnapshot.state,"collected");
  assert.ok(calls.every(nums=>!nums.includes("100")));
});
