import test from "node:test";
import assert from "node:assert/strict";
import {canCancelPostReceiptComponent,cancellationAmendmentLine,isCancelledRequestComponent} from "../lib/operations-component-removal.mjs";
import {readFileSync} from "node:fs";
const ready={id:"2",orderType:"Request Products",status:"In Progress",svApproval:"Approved",quantity:1,quantityRequested:1,receivedQty:0,remainingQty:1,deliveredQty:0};
test("unreceived row becomes an expected-quantity amendment, never a DB deletion",()=>{
  assert.equal(canCancelPostReceiptComponent(ready),true);
  assert.deepEqual(cancellationAmendmentLine({id:"2"},ready),{id:"2",requestedQty:0,expectedRequestedQty:1});
  assert.throws(()=>cancellationAmendmentLine({id:"3"},ready));
});
test("received, delivered, ambiguous kit-source and invalid quantity cannot be cancelled",()=>{
  for(const item of [{...ready,receivedQty:1},{...ready,deliveredQty:1},{...ready,status:"Shipped"},{...ready,status:"Arrived"},{...ready,_displaySourceCount:2},{...ready,quantity:0},{...ready,quantity:NaN}])assert.equal(canCancelPostReceiptComponent(item),false);
  assert.throws(()=>cancellationAmendmentLine({id:"2",sourceSpecific:true},ready));
});
test("only a zeroed approved unfulfilled request is omitted from the component list",()=>{
  const cancelled={...ready,quantity:0,quantityRequested:0,remainingQty:0};
  assert.equal(isCancelledRequestComponent(cancelled),true);
  for(const item of [ready,{...cancelled,receivedQty:1},{...cancelled,quantityRequested:1},{...cancelled,remainingQty:1},{...cancelled,svApproval:"Rejected"},{...cancelled,orderType:"Withdrawal Products"},{...cancelled,status:"Arrived"}])assert.equal(isCancelledRequestComponent(item),false);
});
test("modal stages removals and save routes them through signed amendments",()=>{
  const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
  const modal=read("components/orders/OperationsOrdersHeavyModals.jsx"),client=read("components/orders/OperationsOrdersClient.jsx");
  assert.match(modal,/canCancelPostReceiptComponent\(item\)/);
  assert.match(modal,/filter\(item=>!isCancelledRequestComponent\(item\)\)/);
  assert.match(modal,/onDelete\?\.\(\{isNew:true,draftKey:/);
  assert.match(client,/cancellationAmendmentLine\(deletion, editMode.itemsById\?\.\[deletion.id\]\)/);
  assert.match(client,/itemDeletes=\[\]/);
  assert.match(client,/orderIds: selected.orderIds/);
});
