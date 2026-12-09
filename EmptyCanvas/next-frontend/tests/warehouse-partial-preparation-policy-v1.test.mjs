import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {warehouseTabOrder,preparationQuantities} from "../lib/warehouse-preparation-policy.mjs";
import {operationsPickupQuantity,canStartOperationsReceipt} from "../lib/order-handoff-policy.mjs";
import {operationsMatchesTab} from "../lib/operations-remaining-status.mjs";
const order={managedPreparation:true,state:"ready",items:[
 {id:"1",name:"Motor",qty:10,toPrepareQty:6,readyQty:1,preparedQty:4,collectedQty:3},
 {id:"2",name:"Cable",qty:5,toPrepareQty:3,readyQty:2,preparedQty:2,collectedQty:0}
]};
test("each warehouse tab displays its own component quantities, without changing source identity",()=>{
 assert.deepEqual(warehouseTabOrder(order,"preparing").items.map(i=>[i.id,i.qty]),[["1",6],["2",3]]);
 assert.deepEqual(warehouseTabOrder(order,"ready").items.map(i=>[i.id,i.qty]),[["1",1],["2",2]]);
 assert.deepEqual(warehouseTabOrder(order,"collected").items.map(i=>[i.id,i.qty]),[["1",3]]);
 assert.equal(order.items[0].qty,10);
});
test("draft preparation starts empty and rejects invalid/over-limit input",()=>{
 assert.equal(Object.keys(preparationQuantities(order.items,{})).length,0);
 assert.deepEqual({...preparationQuantities(order.items,{"1":"2","2":""})},{"1":2});
 for(const x of ["-1","6.1","1.1234567","Infinity","NaN"])assert.equal(preparationQuantities(order.items,{"1":x}),null);
});
test("managed pickup honors readiness even after a first receipt; legacy behavior stays unchanged",()=>{
 for(const stage of [2,3,4]){
  const group={stage,hasApproved:true,hasRemaining:true,hasPickupRows:true,orderType:"Request Products",items:[{managedPreparation:true,handoffState:"ready",warehouseReadyQty:1}]};
  assert.equal(canStartOperationsReceipt(group),true);
  assert.equal(operationsMatchesTab(group,"pickup"),true);
  for(const state of ["preparing","collected","invalid","unavailable"]){
   const blocked={...group,items:[{...group.items[0],handoffState:state,warehouseReadyQty:0}]};
   assert.equal(canStartOperationsReceipt(blocked),false);
   assert.equal(operationsMatchesTab(blocked,"pickup"),false);
  }
 }
 assert.equal(operationsPickupQuantity({managedPreparation:true,warehouseReadyQty:2},-5),-2);
 assert.equal(operationsPickupQuantity({managedPreparation:true,warehouseReadyQty:0},5),0);
 assert.equal(operationsPickupQuantity({},5),5);
});

test("details show only the tab quantity; Required uses the remaining balance",()=>{
 const detail=readFileSync(new URL("../components/orders/HandoffOrderDetail.jsx",import.meta.url),"utf8");
 const form=readFileSync(new URL("../components/orders/WarehousePreparationForm.jsx",import.meta.url),"utf8");
 const row=readFileSync(new URL("../components/orders/OrderQuantityFormParts.jsx",import.meta.url),"utf8");
 assert.doesNotMatch(detail,/oh-preparation-balance|To prepare \{Number\(item\.toPrepareQty\)/);
 assert.match(detail,/<span>QTY<\/span><strong>\{Math\.abs\(Number\(item\.qty\)\|\|0\)\}/);
 assert.match(form,/const limit = Number\(item\.toPrepareQty\)/);
 assert.match(form,/limitLabel="Required" limitDisplay=\{fmt\(limit\)\}/);
 assert.match(row,/min="0" max=\{limit\}/);
 assert.doesNotMatch(form,/item\.requestedQty/);
});

test("compact preparation sizing is local to the form; numeric input stays at 16px",()=>{
 const css=readFileSync(new URL("../public/css/order-handoff-v1.css",import.meta.url),"utf8");
 assert.match(css,/\.oh-preparation-row\s*\{[^}]+clamp\(104px,29%,148px\)/);
 assert.match(css,/\.oh-preparation-row\s*\{[^}]+minmax\(0,1fr\) 100px/);
 assert.match(css,/\.oh-preparation-name-line strong\s*\{[^}]+font-size:14px[^}]+overflow-wrap:anywhere/);
 assert.match(css,/\.oh-preparation-required,\.oh-preparation-available\s*\{[^}]+min-height:44px/);
 assert.match(css,/\.oh-preparation-form \.oh-preparation-qty input\s*\{font-size:16px/);
});
