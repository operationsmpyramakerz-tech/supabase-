import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { operationsDeliveredTransferQuantity } from "../lib/operations-delivered-transfer.mjs";
import { orderApprovalPdfInput } from "../lib/order-approval-pdf-policy.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const modal = read("components/orders/OperationsOrdersHeavyModals.jsx");
const client = read("components/orders/OperationsOrdersClient.jsx");
const css = read("components/orders/OperationsOrderLayout.module.css");
const route = read("app/api/orders/requested/approval-summary/route.js");
const slice = (a, b) => modal.slice(modal.indexOf(a), modal.indexOf(b));
const { displayedOperationsQuantity, displayedOperationsTotal } = new Function("operationsDeliveredTransferQuantity",
  slice("function text(value)", "function splitNames(value)") +
  slice("function displayedOperationsQuantity(", "// A read-only summary") +
  "\nreturn {displayedOperationsQuantity, displayedOperationsTotal};")(operationsDeliveredTransferQuantity);
const item = { quantityRequested: 20, quantityEditedBySupervisor: 14, quantityReceived: 6, quantityRemaining: 8, quantityReceivedEdited: true, unitPrice: 39, status: "Arrived" };

test("All/approved keep requested or supervisor-edited cost, while received/delivered/remaining use the quantity shown", () => {
  for (const [tab, qty] of [["all",14],["approved",14],["remaining",8],["received",6],["delivered",6],["archive",6]]) {
    assert.equal(displayedOperationsQuantity(item,tab),qty);
    assert.equal(displayedOperationsTotal(item,tab),qty*39);
  }
  assert.equal(displayedOperationsTotal({...item,unitPrice:-39,quantityEditedBySupervisor:-14},"all"),546);
  assert.equal(displayedOperationsTotal({...item,unitPrice:null},"all"),0);
  assert.equal(displayedOperationsQuantity({...item,quantityReceived:0,quantityRemaining:0},"delivered"),14);
});

test("Grand Total and item cost share the same calculation across full, unsliced item data", () => {
  assert.match(modal,/const grandTotal = displayTabItems\.reduce\(\(sum, item\) => sum \+ displayedOperationsTotal\(item, tab\), 0\)/);
  assert.match(modal,/const displayTotal = displayedOperationsTotal\(item, tab\)/);
  assert.match(modal,/layout\.componentsFrame[\s\S]+layout\.grandTotal[\s\S]+formatMoney\(grandTotal\)/);
  assert.doesNotMatch(modal,/>Estimate Total</);
});

test("No tag defaults and resets, permits both group modes, preserves edit selection and export grouping", () => {
  assert.match(modal,/useState\("no-tag"\)/);
  assert.match(modal,/setSortMode\("no-tag"\);\s+editSortModeRef.current = "no-tag"/);
  assert.match(modal,/OrderSortButton value=\{sortMode\} onChange=\{setSortMode\} allowNoTag/);
  assert.match(modal,/if \(action === "edit"\) editSortModeRef.current = sortMode/);
  assert.match(client,/sortMode: options\?\.sortMode \|\| "no-tag"/);
  assert.match(modal,/groupOrderItems\(searchedDisplayItems, effectiveSortMode\)/);
});

test("Operations header is order-specific, compact toolbar above summary, reason inline and row quantities separate", () => {
  assert.match(modal,/id="operations-order-title">\{group.orderIdLabel \|\| type.label\}/);
  assert.match(modal,/className=\{layout.toolbar\}[\s\S]*?aria-label="Download"[\s\S]*?next-operations-order-modal-summary/);
  assert.match(modal,/className=\{layout.operationsClose\}[\s\S]*?ClassicOrderIcon name="x"/);
  assert.match(modal,/className=\{layout.reason\} dir="ltr"><span>Reason<\/span><strong dir="auto">/);
  assert.match(modal,/className=\{layout.quantity\}/);
  assert.match(css,/height: min\(100svh, var\(--operations-visible-height, 100svh\)\) !important/);
  assert.match(css,/calc\(24px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(css,/\.componentsFrame:not\(\.filtered\)/);
});

test("All Operations workflow controls, edit flow and maintenance cards remain available", () => {
  for(const action of ["edit","archive","unarchive","delete","receive","technical-visit","maintenance-log","send-to-stock","withdrawal","delivery","reject"]) assert.match(modal,new RegExp('(?:onAction|menuAction)\\("'+action+'"'));
  assert.match(modal,/onAction\(maintenance \? "maintenance-deliver" : "deliver"/);
  assert.match(modal,/MaintenanceComponentCards items=\{tabItems\}/);
  assert.match(modal,/onSaveEdit\(editChanges\)/);
  assert.match(modal,/onSelectEditCreator/);
  assert.match(modal,/canReadCertificate=\{permissions.export === true\}/);
  assert.match(modal,/verified \? "Approved & Signed" : "Approved"/);
});

const raw = [{id:"1",order_number:"185",team_member_id:"owner-1",order_type:"Request Products",sv_approval:"Approved",status:"In Progress",quantity_requested:14,unit_price:39}];
const getHandler = ({gateOK=true,visible=true,rows=raw,certificate={signatures:[{name:"Abdullah",png:"private"},{name:"Abdullah",png:"private"}]},throwCertificate=false}={}) => {
  let certCalls=0;
  const code=route.replace(/^import .*;\s*$/gm,"").replace(/export (const|async function)/g,"$1");
  const gate=(g,key)=>({...g,ok:g.ok&&gateOK,checked:[...(g.checked||[]),key]});
  const handler=new Function("NextResponse","getLegacyAccountGate","featureGate","resolveOrderScope","visibleOrderRow","loadRawOrderRowsByIds","orderApprovalPdfInput","loadOrderApprovalPdfCertificate",
    code+"\nreturn POST;")(
    {json:(payload,{status,headers})=>({payload,status,headers})},async()=>({ok:true,account:{name:"Test"}}),gate,async(account,key)=>{assert.equal(key,"orders.operations.details");return {};},()=>visible,
    async()=>rows,orderApprovalPdfInput,async({input,scope})=>{certCalls++;assert.equal(scope,"operations");assert.equal(input.p_number,"185");if(throwCertificate)throw Error("private error");return certificate;});
  return {handler,certCalls:()=>certCalls};
};
const request = orderIds => ({json:async()=>({orderIds})});

test("Read-only verified certificate returns only signer names and order number without signature image", async() => {
  const mock=getHandler();
  const result=await mock.handler(request(["1"]));
  assert.deepEqual(result.payload,{verified:true,orderId:"ORD-185",signers:["Abdullah"]});
  assert.equal(result.status,200);
  assert.match(result.headers["Cache-Control"],/private, no-store/);
  assert.equal(mock.certCalls(),1);
});
test("Denied, out-of-scope, duplicate, unmatched or mixed orders cannot reveal certificates", async()=> {
  for(const [opts,ids,status] of [[{gateOK:false},["1"],403],[{visible:false},["1"],403],[{},["1","1"],400],[{},["2"],200],[{rows:[{...raw[0],sv_approval:"Rejected"}]},["1"],200]]) {
    const mock=getHandler(opts);
    const result=await mock.handler(request(ids)); assert.equal(result.status,status); assert.deepEqual(result.payload,{verified:false}); assert.equal(mock.certCalls(),0);
  }
});
test("Legacy or unavailable certificate never becomes signed and does not expose an error",async()=>{
  for(const opts of [{certificate:null},{throwCertificate:true}]){
    const mock=getHandler(opts);const result=await mock.handler(request(["1"]));assert.deepEqual(result.payload,{verified:false});
  }
  assert.match(route,/"orders.operations.view"\), "orders.operations.details"\), "orders.operations.export"/);
  assert.doesNotMatch(route,/export async function (GET|PUT|PATCH|DELETE)/);
});

test("Component rows never render status badges, and the actions row only exists when Reject is permitted", () => {
  const render = slice("  const renderItem = (item, index)", "  const workflowActions =");
  assert.doesNotMatch(render, /co-item-status|showItemStatus|STATUS_COLORS|itemStatus\(/);
  assert.match(render, /const showReject = !isEditing && canRejectComponents && permitted\("approve"\) && itemId/);
  assert.match(render, /\{showReject \? <div className="co-item-right">/);
  assert.match(render, /actionScope: "component", actionItemName: itemName/);
  assert.match(render, /className=\{layout.quantity\}/);
  assert.match(render, /role=\{isEditing \? "button" : undefined\}/);
  assert.match(modal, /<Progress stage=\{group.stage\} \/>/);
  assert.match(modal, /<OperationsApprovalSummary key=\{group.key\}/);
});
