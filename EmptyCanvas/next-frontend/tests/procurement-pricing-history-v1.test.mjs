import test from "node:test";
import assert from "node:assert/strict";
import {procurementGrandTotal,procurementUnitPrice,procurementMoney} from "../lib/procurement-prices.mjs";
import {historyEvents} from "../lib/order-history-policy.mjs";

test("procurement grand total uses all quantities in the open tab, including decimals and explicit zeros",()=>{
  const items=[{id:"belt",qty:2.5},{id:"box",qty:1},{id:"extra",qty:0.5}];
  const prices={belt:28.75,box:0,extra:4};
  assert.equal(procurementMoney(procurementGrandTotal(items,prices)),"EGP 73.88");
  assert.equal(procurementUnitPrice(prices,"box"),0);
  assert.equal(procurementUnitPrice(prices,"not-priced"),null);
  assert.equal(procurementGrandTotal(items,{belt:28.75,box:0}),null);
  assert.equal(procurementGrandTotal(items,{...prices,extra:null}),null);
});

test("shared order timeline accepts verified procurement moves chronologically",()=>{
  const actions=["procurement_received","procurement_purchased","procurement_referred"];
  const events=actions.map((action,i)=>({id:String(i),action,actor:"Test",at:`2026-12-10T12:0${2-i}:00Z`}));
  assert.deepEqual(historyEvents({events}).map(e=>e.action),[...actions].reverse());
});
