import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { MEMBER_SCOPED_ORDER_PAGES, orderMemberPage, orderMemberPageForAction, intersectOrderOwners, parseOrderMemberSelection } from "../lib/order-page-member-policy.mjs";
import { ownerInOrderScope, orderCardAllows } from "../lib/order-data-scope.mjs";

const src=path=>fs.readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("seven separate page keys, no accidental access for non-order pages",()=>{
 for (const [key,label] of Object.entries(MEMBER_SCOPED_ORDER_PAGES)) {
  assert.equal(orderMemberPage({pageName:label}),key);
  assert.equal(orderMemberPageForAction(key+".view"),key);
 }
 assert.equal(orderMemberPage({routePath:"/next/shopping-cart"}),null);
 assert.equal(orderMemberPageForAction("orders.myview"),null);
});
test("multiple IDs, exact ownership, no permission expansion through Own or Team",()=>{
 const ids=["111","222"];
 assert.deepEqual(intersectOrderOwners({scope:"all",visibleIds:[]},ids),{scope:"selected",visibleIds:ids});
 assert.deepEqual(intersectOrderOwners({scope:"team",visibleIds:["222","333"]},ids),{scope:"selected",visibleIds:["222"]});
 assert.deepEqual(intersectOrderOwners({scope:"own",visibleIds:["111"]},ids),{scope:"selected",visibleIds:["111"]});
 assert.deepEqual(intersectOrderOwners({scope:"own",visibleIds:["333"]},[]),{scope:"selected",visibleIds:[]});
 assert.equal(ownerInOrderScope({team_member_name:"111"},"selected",ids),false);
 assert.equal(ownerInOrderScope({team_member_id:"222"},"selected",ids),true);
 assert.equal(orderCardAllows({scopes:{view:"selected",edit:"selected"},idsByAction:{view:ids,edit:["111"]}},"edit",{items:[{createdById:"222"}]}),false);
});
test("validates user IDs, empty selection and revision",()=>{
 assert.deepEqual(parseOrderMemberSelection({enabled:true,memberIds:["2","1"],revision:null}),{enabled:true,memberIds:["1","2"],revision:null});
 assert.deepEqual(parseOrderMemberSelection({enabled:false,memberIds:["2"],revision:"3"}),{enabled:false,memberIds:[],revision:"3"});
 for(const draft of [{memberIds:["1","1"],revision:"2"},{memberIds:["1|2"],revision:null},{memberIds:["2"],revision:2}])
  assert.throws(()=>parseOrderMemberSelection({enabled:true,...draft}),{status:400});
});
test("same server boundary is used for queue lists, direct links, approvals and procurement mutations",()=>{
 const h=src("lib/order-handoff-server.js"), p=src("lib/procurement-orders-server.js");
 assert.match(h,/visibleOrderRecords\(actor,"orders\."\+mode,payload.orders/);
 assert.match(h,/assertOrderRecordVisible\(actor,"orders\."\+mode,\{number:exact\}\)/);
 assert.match(h,/assertOrderRecordVisible\(actor,"orders\."\+mode,\{number\}\)/);
 assert.match(p,/visibleOrderRecords\(actor,"orders.procurement",\[\],data.orders/);
 assert.ok(p.match(/assertOrderRecordVisible\(actor,"orders.procurement"/g).length>=3);
 assert.match(src("app/api/orders/handoff/creator/route.js"),/assertOrderRecordVisible\(actor/);
 assert.match(src("app/api/approvals/maintenance-report/route.js"),/verifyOrderVisibility\(account,input.number\)/);
 assert.match(src("lib/reviewer-visibility-service.js"),/exactMemberIds: true/);
 assert.doesNotMatch(src("components/users-center/UsersCenterDialogs.jsx"),/<SvAccessManager|<SvAccessModal/);
 assert.match(src("components/users-center/UsersCenterDialogs.jsx"),/<OrderPageMemberVisibility member=\{member\} page=\{ownerPage\}/);
});

test("direct Accounts and Warehouse lookups reject a hidden owner before the exact RPC",async()=>{
 const code=src("lib/order-handoff-server.js").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 const calls=[];
 const get=Function("rpc","assertOrderRecordVisible",code+"\nreturn loadExactHandoffOrder;")(
  async (name,body)=>{calls.push(name);return {orders:[{orderNumber:body.p_number}]};},
  async (actor,page,{number})=>{assert.equal(actor,"1");calls.push(page);if(number!=="42")throw Object.assign(new Error("Denied"),{status:403});}
 );
 for(const mode of ["accounts","warehouse"]){
  calls.length=0;
  await assert.rejects(get("1",mode,"43"),{status:403});
  assert.deepEqual(calls,["orders."+mode]);
  assert.deepEqual(await get("1",mode,"42"),{orders:[{orderNumber:"42"}]});
  assert.deepEqual(calls,["orders."+mode,"orders."+mode,"erp_order_handoff_exact_v1"]);
 }
});
