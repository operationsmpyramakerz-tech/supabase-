import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { operationsDeliveredTransferQuantity } from "../lib/operations-delivered-transfer.mjs";
import { operationsPickupQuantity } from "../lib/order-handoff-policy.mjs";
import { orderApprovalPdfInput } from "../lib/order-approval-pdf-policy.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const modal = read("components/orders/OperationsOrdersHeavyModals.jsx");
const client = read("components/orders/OperationsOrdersClient.jsx");
const sheet = read("components/orders/OperationsOrderSheet.jsx");
const css = read("components/orders/OperationsOrderLayout.module.css");
const route = read("app/api/orders/requested/approval-summary/route.js");
const slice = (a, b) => modal.slice(modal.indexOf(a), modal.indexOf(b));
const { displayedOperationsQuantity, displayedOperationsTotal } = new Function("operationsDeliveredTransferQuantity","operationsPickupQuantity",
  slice("function text(value)", "function splitNames(value)") +
  slice("function displayedOperationsQuantity(", "// A read-only summary") +
  "\nreturn {displayedOperationsQuantity, displayedOperationsTotal};")(operationsDeliveredTransferQuantity,operationsPickupQuantity);
const item = { quantityRequested: 20, quantityEditedBySupervisor: 14, quantityReceived: 6, quantityRemaining: 8, quantityReceivedEdited: true, unitPrice: 39, status: "Arrived" };

test("All/approved keep requested or supervisor-edited cost, while received/delivered/remaining use the quantity shown", () => {
  for (const [tab, qty] of [["all",14],["pickup",8],["remaining",8],["received",6],["delivered",6],["archive",6]]) {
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
  assert.match(sheet,/id="operations-order-title">\{group.orderIdLabel \|\| type.label\}/);
  assert.match(modal,/className=\{layout.toolbar\}[\s\S]*?aria-label="Download"[\s\S]*?next-operations-order-modal-summary/);
  assert.match(sheet,/className=\{layout.operationsClose\}[\s\S]*?ClassicOrderIcon name="x"/);
  assert.match(modal,/className=\{layout.reason\} dir="ltr"><span>Reason<\/span><strong dir="auto">/);
  assert.match(modal,/className=\{layout.quantity\}/);
  assert.match(css,/height: min\(100svh, var\(--operations-visible-height, 100svh\)\) !important/);
  assert.match(css,/calc\(24px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(css,/\.componentsFrame:not\(\.filtered\)/);
});

test("All Operations workflow controls, edit flow and maintenance cards remain available", () => {
  for(const action of ["edit","archive","unarchive","delete","receive","technical-visit","maintenance-log","send-to-stock","withdrawal","delivery"]) assert.match(modal,new RegExp('(?:onAction|menuAction)\\("'+action+'"'));
  assert.match(modal,/onAction\(maintenance \? "maintenance-deliver" : "deliver"/);
  assert.match(modal,/MaintenanceComponentCards items=\{tabItems\}/);
  assert.match(modal,/onSaveEdit\(editChanges\)/);
  assert.match(modal,/onSelectEditCreator/);
  assert.match(client,/scope: "operations"[\s\S]*permissions.export === true[\s\S]*orderCardAllows\(scopePolicy, "export", signatureGroup\)/);
  assert.match(modal,/if \(signatures.length\) return <OrderApprovalSignatureCards/);
  assert.match(modal,/<strong>Approved<\/strong>/);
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

test("Component rows never render status badges or Operations rejection controls", () => {
  const render = slice("  const renderItem = (item, index)", "  const workflowActions =");
  assert.doesNotMatch(render, /co-item-status|showItemStatus|STATUS_COLORS|itemStatus\(/);
  assert.doesNotMatch(render, /showReject|canRejectComponents|Reject component|onAction\("reject"/);
  assert.doesNotMatch(modal, /function RejectModal|<RejectModal/);
  assert.match(render, /className=\{layout.quantity\}/);
  assert.match(render, /role=\{isEditing \? "button" : undefined\}/);
  assert.match(modal, /<OrderProgressTrack stage=\{orderDetailsProgressStage\(group, group.stage\)\} \/>/);
  assert.match(modal, /<OperationsApprovalSummary signatures=\{approvalSignatures\}/);
});

test("Pickup export uses the exact outstanding quantity and cost without changing other exports", async () => {
  const service = read("lib/order-export-service.js");
  const code = service.slice(service.indexOf("async function buildOrderExportPayload("), service.indexOf("const COMBINED_ORDER_METRIC_KEY_SET"));
  const fixture = [
    {id:"1",quantity:10,quantityRequested:10,quantityReceived:4,quantityRemaining:6,unitPrice:25,status:"Shipped",productName:"Component A"},
    {id:"2",quantity:5,quantityRequested:5,quantityReceived:null,quantityRemaining:5,unitPrice:10,status:"Shipped",productName:"Component B"},
  ];
  const build = new Function("text","normKey","roundQty","computeOrderIdRange","receiptPresentation","exportProductResourceUrl","normalizeRepeatedComponentMode","placeCombinedRows","splitRowsBySources",code+"\nreturn buildOrderExportPayload;")(
    value=>String(value??"").trim(),value=>String(value??"").toLowerCase(),value=>value,()=> "ORD-185",()=>({}),()=>"",()=> "merge",rows=>rows,rows=>rows);
  const args = {preparedItems:fixture,preparedProductMaps:{byId:new Map(),byName:new Map()}};
  const pickup = await build(["1","2"],{}, {...args,pickupQuantities:true});
  assert.deepEqual(pickup.rows.map(row=>[row.qty,row.total]), [[6,150],[5,50]]);
  assert.equal(pickup.grandTotal,200);
  const original = await build(["1","2"],{},args);
  assert.deepEqual(original.rows.map(row=>[row.qty,row.total]),[[4,100],[5,50]]);
  assert.match(service,/approvalExportScope === "operations" && \["pickup", "remaining"\]/);
  const tabs = client.slice(client.indexOf("const STATUS_TABS"),client.indexOf("const STATUS_COLORS"));
  assert.doesNotMatch(tabs,/key: "remaining"/);
});
