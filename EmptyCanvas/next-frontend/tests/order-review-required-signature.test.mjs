import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parseReviewSignInput,requiresSignedOrderReview,REVIEW_SIGN_ACTIONS} from "../lib/orders-review-sign-policy.mjs";
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const modal = read("components/orders/OrdersReviewHeavyModals.jsx");
const signer = read("components/approvals/OrderSignPanel.jsx");

test("all pending ordinary Orders Review order types use the compact signed review instead of legacy actions", () => {
  assert.match(modal, /const requiredReview = requiresSignedOrderReview\(REVIEW_SIGN_ACTIONS\[typeKey\]\)/);
  assert.match(modal, /const legacy = \(!requiredReview && !signTarget\) \|\| \(typeKey === "requestproducts" && legacyKey === signKey\)/);
  assert.match(modal, /const canDecideAll = canAct && permissions.bulk_approve && legacy/);
  assert.match(modal, /legacy && permissions.approve \? <button/);
  assert.match(modal, /permissions.quantity \? <button[^\n]+Edit qty/);
  assert.doesNotMatch(modal, /Component actions|compactLegacy/);
  assert.match(modal, /<OrderSignPanel[^\n]+ compactFooter /);
  assert.match(signer, /Return for revision<\/button>/);
  assert.match(signer, /Confirm your signed approval/);
  assert.match(signer, /if\(busy\|\|clickedConfirm!==true/);
  assert.match(signer, /signature.version!==data.signatureVersion/);
});
test("null preview ID belongs only to confirmed, revision-bound decisions for required types", () => {
  const base={surface:"review",number:"198",operation:"decide",id:null,revision:"a".repeat(64),decision:"approve",signature:"1",confirmed:true};
  for(const action of Object.values(REVIEW_SIGN_ACTIONS)){
   assert.equal(requiresSignedOrderReview(action),true);
   assert.equal(parseReviewSignInput({...base,action},"decide").p_request,null);
   assert.throws(()=>parseReviewSignInput({...base,action,confirmed:false},"decide"));
   assert.throws(()=>parseReviewSignInput({...base,action,signature:null},"decide"));
   assert.throws(()=>parseReviewSignInput({...base,action,id:undefined},"decide"));
   assert.throws(()=>parseReviewSignInput({...base,action,operation:"resubmit",signature:null,decision:null},"resubmit"));
   assert.throws(()=>parseReviewSignInput({...base,action,signature:null,decision:"return",reason:" "},"decide"));
   assert.equal(parseReviewSignInput({...base,action,signature:null,decision:"return",reason:"Fix quantities"},"decide").p_reason,"Fix quantities");
  }
  assert.throws(()=>parseReviewSignInput({...base,action:"expenses.settlement"},"decide"));
  assert.match(read("lib/orders-review-sign.js"),/const rpcName="erp_orders_review_direct_sign_v1"/);
});
test("technical visit and log preserve the original signed issue and serial", () => {
  assert.match(read("lib/operations-orders-data.js"),/patch.maintenance_visit_issue = rowIssue;[\s\S]*?else if \(!maintenance && rowIssue/);
  const log=read("lib/maintenance-orders-data.js");
  assert.doesNotMatch(log,/patch.serial_number =/);
  assert.match(log,/logs: history/);
  assert.match(read("lib/order-details-data.js"),/serialNumber: latestMaintenanceLog\?\.serialNumber \|\| serialNumber/);
});
