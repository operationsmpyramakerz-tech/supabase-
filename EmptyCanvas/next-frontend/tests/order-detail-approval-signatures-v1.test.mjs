import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {orderApprovalPdfInput} from "../lib/order-approval-pdf-policy.mjs";
import {readReviewSignRequest,reviewSignTarget} from "../lib/orders-review-sign-policy.mjs";
import {canViewMyOrderRow} from "../lib/my-orders-owner-visibility.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const raw = [{id:"1", order_number:"185", team_member_id:"owner-1", order_type:"Request Products",
  sv_approval:"Approved", status:"Delivered", quantity_requested:14}];
const cert = { signatures: [
  {ordinal:2, name:"أحمد الطويل", decidedAt:"2026-12-02T13:00:00Z", png:"second", version:"9"},
  {ordinal:1, name:"Abdullah", decidedAt:"2026-12-02T12:00:00Z", png:"first", digest:"secret"},
], revision:"secret" };
const request = (body, headers = {}) => new Request("https://erp.example/next/api/orders/approval-signatures", {
  method:"POST", headers:{"Content-Type":"application/json",...headers}, body:JSON.stringify(body),
});
const body = (scope = "operations", overrides = {}) => ({scope, orderNumber:"185", orderIds:["1"], ...overrides});
const handler = ({ denied, visible = true, rows = raw, account = {teamMemberId:"owner-1"}, certificate = cert, fail } = {}) => {
  const calls = [];
  const code = read("app/api/orders/approval-signatures/route.js")
    .replace(/^import .*;\s*$/gm, "").replace(/export (const|async function)/g, "$1");
  const post = new Function("NextResponse", "getLegacyAccountGate", "featureGate", "resolveOrderScope", "visibleOrderRow",
    "loadRawOrderRowsByIds", "orderApprovalPdfInput", "loadOrderApprovalPdfCertificate", "loadHandoffOrderApprovalCertificate",
    "readReviewSignRequest","canViewMyOrderRow","reviewSignTarget", code+"\nreturn POST;")(
      {json:(data, {status,headers}) => ({data,status,headers})},
      async pages => {calls.push(pages);return {ok:true,account};},
      (gate, feature) => {calls.push(feature);return feature===denied ? {ok:false,status:403} : gate;},
      async () => ({ scope:null }), () => visible, async () => rows, orderApprovalPdfInput,
      async ({scope,input})=>{calls.push("cert:"+scope+":"+input.p_action); if(fail)throw new Error("private");return certificate;},
      async ({scope,orderNumber})=>{calls.push("exact:"+scope+":"+orderNumber); if(fail)throw Object.assign(new Error("private"),{status:403});return certificate;},
      readReviewSignRequest,canViewMyOrderRow,reviewSignTarget);
  return {calls, post};
};
test("Returns only recorded signature presentation in decision order and never caches it", async ()=>{
  const h=handler();
  const res=await h.post(request(body()));
  assert.equal(res.status,200);
  assert.match(res.headers["Cache-Control"],/private, no-store/);
  assert.deepEqual(res.data,{orderNumber:"185", signatures:[
    {ordinal:1,name:"Abdullah",decidedAt:"2026-12-02T12:00:00Z",png:"first"},
    {ordinal:2,name:"أحمد الطويل",decidedAt:"2026-12-02T13:00:00Z",png:"second"},
  ]});
});
test("Requires each workspace authorization and fails closed for changed, legacy, or wrong-order data", async ()=>{
  for (const [options, payload, status] of [
    [{denied:"orders.operations.export"},body(),403],
    [{visible:false},body(),403],
    [{account:{teamMemberId:"another"}},body("current"),403],
    [{denied:"orders.review.view_details"},body("review"),403],
    [{denied:"orders.maintenance.export"},body("maintenance"),403],
    [{},body("maintenance"),200],
    [{certificate:null},body(),200],
    [{fail:true},body(),503],
    [{rows:[{...raw[0],source_proposal_id:"17"}]},body(),200],
    [{rows:[{...raw[0],sv_approval:"Rejected"}]},body(),200],
    [{},body("operations",{orderNumber:"186"}),200],
    [{},body("operations",{orderIds:["1","1"]}),400],
    [{},body("unknown"),400],
  ]) {
    const h=handler(options);
    const result=await h.post(request(payload));
    assert.equal(result.status,status,JSON.stringify(payload));
    assert.deepEqual(result.data,{signatures:[]});
  }
  const h=handler();
  assert.equal((await h.post(request(body(),{"Sec-Fetch-Site":"cross-site"}))).status,403);
  assert.equal(h.calls.length,0);
});
test("Accounts and Warehouse use only exact server-authorized order snapshots", async ()=>{
  for (const scope of ["accounts","warehouse"]) {
    const h=handler();
    assert.equal((await h.post(request({scope,orderNumber:"185"}))).data.signatures.length,2);
    assert.deepEqual(h.calls,["exact:"+scope+":185"]);
    assert.equal((await h.post(request(body(scope)))).status,400);
    assert.deepEqual((await handler({fail:true}).post(request({scope,orderNumber:"185"}))).data,{signatures:[]});
  }
  const source=read("lib/handoff-approval-signatures-server.js");
  const handoff=source.slice(source.indexOf("export async function loadHandoffOrderApprovalCertificate"));
  assert.match(handoff,/handoffGate\(scope, "view_details"\)[\s\S]*await load\(actor, orderNumber[\s\S]*featureAllowed\(account, `orders\.\$\{scope\}\.export`\) \? loadReviewCertificate/);
  assert.match(source,/orderApprovalPdfInput\(snapshot.rows, ids, "pdf"\)/);
  assert.match(source,/validateOrderApprovalPdfCertificate\(data, input\)[\s\S]*await assertFresh\(actor, snapshot\)/);
});
test("Order views use the shared right-aligned one-column card below their content", ()=>{
  for (const name of ["OperationsOrdersHeavyModals","OrdersReviewHeavyModals","CurrentOrdersHeavyModals","MaintenanceHeavyModals","HandoffOrderDetail"])
    assert.match(read("components/orders/"+name+".jsx"),/from "\.\/OrderApprovalSignatures"/);
  const shared=read("components/orders/OrderApprovalSignatures.jsx");
  const css=read("components/orders/OrderApprovalSignatures.module.css");
  assert.match(css,/flex-direction: column;[\s\S]*align-items: flex-end;/);
  assert.match(shared,/HEAD OF DEPARTMENT[\s\S]*<time dateTime=\{decidedAt\}/);
  assert.match(shared,/timeZone: "Africa\/Cairo"/);
  assert.match(shared,/result\?\.request === request && result.refreshKey === refreshKey/);
  const handoff=read("components/orders/HandoffOrderDetail.jsx");
  assert.match(handoff,/order\.accountsAt && !approvalSignatures.some\(signature => signature.role === "accounts"\)[\s\S]*Last preparation[\s\S]*<OrderApprovalSignatureCards[^>]+>[\s\S]*oh-action-footer/);
});

test("Operations uses the same verified certificate, independently of fulfillment stage, for all three order types", async () => {
  for (const [type, suffix] of [
    ["Request Products", "request_products"],
    ["Withdraw Products", "withdraw_products"],
    ["Request Maintenance", "request_maintenance"],
  ]) {
    for (const status of ["In progress", "Shipped", "Arrived"]) {
      const h = handler({ rows: [{ ...raw[0], order_type: type, status }] });
      const result = await h.post(request(body()));
      assert.equal(result.status, 200);
      assert.equal(result.data.signatures.length, 2);
      assert.ok(h.calls.includes("cert:operations:orders.review." + suffix));
    }
    const archived = handler({ rows: [{ ...raw[0], order_type: type, status: "Archive" }] });
    assert.deepEqual((await archived.post(request(body()))).data.signatures, []);
    const rejected = handler({ rows: [{ ...raw[0], order_type: type, sv_approval: "Rejected" }] });
    assert.deepEqual((await rejected.post(request(body()))).data.signatures, []);
  }
});

test("Operations only displays approved certificates supplied by the server after the shared components frame", () => {
  const client = read("components/orders/OperationsOrdersClient.jsx");
  const lookup = client.slice(client.indexOf("const signatureGroup"), client.indexOf("const visibleOrder"));
  assert.match(lookup, /lower\(item\?\.svApproval \?\? item\?\.sv_approval\) === "approved"/);
  assert.match(lookup, /permissions.export === true/);
  assert.match(lookup, /orderCardAllows\(scopePolicy, "export", signatureGroup\)/);
  assert.doesNotMatch(lookup, /itemDecision\(/);
  const modal = read("components/orders/OperationsOrdersHeavyModals.jsx");
  const body = modal.slice(modal.indexOf('{!maintenance ? <div className={layout.reason}'));
  assert.match(body, /layout.componentsFrame[\s\S]*<MaintenanceComponentCards[\s\S]*layout.grandTotal[\s\S]*!isEditing && !archived && \(approvalSignatures.length > 0 \|\| allApproved\)[\s\S]*<OperationsApprovalSummary[\s\S]*\{workflowActions\}/);
  assert.match(modal, /if \(signatures.length\) return <OrderApprovalSignatureCards signatures=\{signatures\}/);
  assert.doesNotMatch(modal, /Approved &amp; Signed|Sign &amp; Approve/);
});
