import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const modal = read("components/orders/OrdersReviewHeavyModals.jsx");
const client = read("components/orders/OrdersReviewClient.jsx");
const signature = read("components/approvals/OrderSignPanel.jsx");

test("only legacy withdrawal and maintenance move the bulk actions below order content", () => {
  assert.match(modal, /const compactLegacy = legacy && \(maintenance \|\| orderTypeKey\(group.orderType\) === "withdrawproducts"\)/);
  assert.match(modal, /const legacy = !signTarget \|\| legacyKey === signKey/);
  assert.match(modal, /onLegacy=\{enabled=>setLegacyKey\(enabled\?signKey:""\)\}/);
  assert.match(signature, /onLegacy\?\.\(result.legacy===true\)/);
  assert.match(modal, /canDecideAll && !compactLegacy \? <div className="next-review-bulk-actions"/);
  assert.match(modal, /<OrderApprovalSignatureCards[^\n]+\n\s*<\/div>\s*<\/div>\s*\{approvalPanel\}\s*\{compactLegacy && canDecideAll/);
  assert.match(modal, /itemActions && compactLegacy \? <details/);
  assert.match(modal, /legacy && permissions.approve \? <button/);
  assert.match(modal, /permissions.quantity \? <button/);
});
test("legacy footer stays permission-bound and keeps whole-order decisions separate from signing", () => {
  const footer = modal.slice(modal.indexOf("{compactLegacy && canDecideAll"), modal.indexOf("{historyOpen && canHistory && historyNumber ? <OrderHistoryTimeline"));
  assert.match(modal, /const canDecideAll = canAct && permissions.bulk_approve && legacy/);
  assert.match(footer, /hidden search results/);
  for (const decision of ["Approved", "Rejected"]) {
    assert.ok(footer.includes(`disabled={busyGroup} onClick={() => onBulkDecision(group, "${decision}")}`));
  }
  assert.doesNotMatch(footer, /Sign &amp; Approve|signatureVersion|onSignedChange/);
  assert.match(client, /function beginBulkDecision[\s\S]*?decision === "Rejected"[^\n]+setRejectionState/);
  assert.match(client, /action: "bulk-approval", orderIds: ids/);
});
