import test from "node:test";
import assert from "node:assert/strict";
import { orderHandoffState, canStartOperationsReceipt, HANDOFF_LABELS } from "../lib/order-handoff-policy.mjs";
const group=(state,stage=2,type="Request Products")=>({stage,orderType:type,items:[{handoffState:state}]});
test("Operations cannot receive a newly approved order until Warehouse Ready",()=>{
  for(const state of ["pending_accounts","preparing","review_pending","invalid","unavailable",undefined]){
    assert.equal(canStartOperationsReceipt(group(state)),false);
    assert.ok(HANDOFF_LABELS[orderHandoffState(group(state))]);
  }
  assert.equal(canStartOperationsReceipt(group("ready")),true);
  assert.equal(orderHandoffState(group("ready")),"ready");
});
test("maintenance, non-review proposals and already started receipts preserve their existing actions",()=>{
  for(const g of [group("legacy"),group("not_applicable"),group(undefined,3),group(undefined,4),group(undefined,2,"Request Maintenance")]){
    assert.equal(canStartOperationsReceipt(g),true);
  }
  assert.equal(canStartOperationsReceipt(group("preparing",2,"Withdraw Products")),false);
});
