import test from "node:test";
import assert from "node:assert/strict";
import {availabilityQuantities,warehouseTabOrder} from "../lib/warehouse-preparation-policy.mjs";
import {HANDOFF_LABELS,canStartOperationsReceipt} from "../lib/order-handoff-policy.mjs";
import {classifyCurrentOrder} from "../lib/current-order-stage.mjs";
import {productFulfillmentStage} from "../lib/order-fulfillment-progress.mjs";
import {historyEvents} from "../lib/order-history-policy.mjs";
const rows=[{id:"1",qty:10},{id:"2",qty:3}];
test("availability must explicitly account for all approved lines",()=>{
 assert.equal(availabilityQuantities(rows,{"1":"4"}),null);
 assert.equal(availabilityQuantities(rows,{"1":"4","2":""}),null);
 assert.deepEqual({...availabilityQuantities(rows,{"1":"4","2":"0"})},{"1":4,"2":0});
 assert.deepEqual({...availabilityQuantities(rows,{"1":"0","2":"0"})},{"1":0,"2":0});
 assert.equal(availabilityQuantities(rows,{"1":11,"2":0}),null);
 assert.equal(availabilityQuantities(rows,{"1":-1,"2":0}),null);
 assert.equal(availabilityQuantities(rows,{"1":0.0000001,"2":0}),null);
});
test("warehouse review is visible but cannot be picked up before Accounts approval",()=>{
 const group={stage:2,orderType:"Request Products",items:[{handoffState:"warehouse_review"}]};
 assert.equal(HANDOFF_LABELS.warehouse_review,"Warehouse Review");
 assert.equal(canStartOperationsReceipt(group),false);
 assert.equal(canStartOperationsReceipt({...group,items:[{handoffState:"pending_accounts"}]}),false);
 assert.equal(classifyCurrentOrder([{orderType:"Request Products",status:"In progress",svApproval:"Approved",currentStageSnapshot:{state:"warehouse_review"}}]).label,"Warehouse Review");
 assert.equal(productFulfillmentStage([], "warehouse_review"),2);
 assert.equal(productFulfillmentStage([], "pending_accounts"),1);
 assert.equal(warehouseTabOrder({state:"warehouse_review",items:rows},"preparing").state,"warehouse_review");
});
test("recorded Warehouse review appears in existing timeline",()=>{
 assert.equal(historyEvents({events:[{id:"1",action:"warehouse_assessed",at:"2026-12-31T12:00:00Z"}]}).length,1);
});
