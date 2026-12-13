import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HANDOFF_WORKSPACE_TABS, handoffDisplayLabel } from "../lib/order-handoff-view.mjs";
import { productFulfillmentStage } from "../lib/order-fulfillment-progress.mjs";

const read = file => readFileSync(new URL("../" + file, import.meta.url),"utf8");
test("legacy Warehouse preparation tabs remain; Returns tabs have independent states", () => {
  assert.deepEqual(HANDOFF_WORKSPACE_TABS.warehouse.map(x=>x.key),
    ["preparing","ready","collected"]);
  assert.deepEqual(HANDOFF_WORKSPACE_TABS.warehouseReturns.map(x=>x.key),
    ["withdrawal_receiving","withdrawal_received"]);
  assert.deepEqual(HANDOFF_WORKSPACE_TABS.accounts.map(x=>x.key),["pending_accounts","approved"]);
  for (const [status,step] of [["withdrawal_pickup",2],["withdrawal_receiving",3],["withdrawal_received",3],["withdrawal_closed",4]]) {
    assert.equal(productFulfillmentStage([],status),step);
  }
  assert.equal(handoffDisplayLabel("withdrawal_closed","warehouse"),"Delivered");
});
test("Operations sends only the dedicated pickup/close actions with distinct receipt evidence", () => {
  const modal=read("components/orders/OperationsOrdersHeavyModals.jsx");
  assert.match(modal,/Pickup receipt from the owner/);
  assert.match(modal,/files.length > 5/);
  assert.match(modal,/returnRow\.withdrawalCanClose/);
  assert.match(modal,/Warehouse receipt photos/);
  const client=read("components/orders/OperationsOrdersClient.jsx");
  assert.match(client,/pickup \? "withdrawal-pickup" : "withdrawal-close"/);
  assert.match(client,/orderReceiptDataUrls: images/);
  const route=read("app/api/orders/operations/mutations-direct/route.js");
  assert.match(route,/withdrawal-pickup": "orders.operations.ship"/);
  assert.match(route,/withdrawal-close": "orders.operations.receive"/);
  assert.match(route,/if \(action === "mark-arrived" \|\| withdrawalAction \|\| pickupEvidence\)[\s\S]*orders.operations.upload_receipt/);
  assert.match(route,/assertOrderIdsInScope[\s\S]*commitWithdrawalReturn\(\{/);
});
