import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const modal = source("components/orders/OrdersReviewHeavyModals.jsx");
const panel = source("components/approvals/OrderSignPanel.jsx");
const css = source("components/orders/ReviewOrderLayout.module.css");

test("the new layout keeps maintenance and Approvals Center on their original presentation", () => {
  assert.match(modal, /const redesigned = !maintenance;/);
  assert.match(modal, /compactFooter=\{redesigned\}/);
  assert.match(modal, /\{!redesigned \? approvalPanel : null\}/);
  assert.match(modal, /\{redesigned \? approvalPanel : null\}/);
  assert.match(panel, /if\(compactFooter&&surface==="review"\)/);
  assert.doesNotMatch(source("components/approvals/ApprovalCenterClient.jsx"), /compactFooter=/);
});

test("order ID and toolbar precede summary; frame is separate from all-order total", () => {
  assert.match(modal, /const headerTitle = redesigned \? group.orderIdLabel/);
  const body = modal.slice(modal.indexOf("const toolbar ="));
  assert.ok(body.indexOf("{redesigned ? toolbar : null}") < body.indexOf("next-review-order-modal-summary"));
  assert.match(body, /aria-label="Download"/);
  assert.match(body, /collapseOnToggle=\{redesigned\}/);
  assert.match(body, /layout.componentsFrame/);
  assert.ok(body.indexOf("layout.componentsFrame") < body.indexOf("layout.grandTotal"));
  assert.match(body, /formatMoney\(grandTotal\)/);
  assert.match(modal, /grandTotal = group.items.reduce\(\(sum, item\) => sum \+ itemTotal\(item\), 0\)/);
  assert.match(css, /componentsFrame:not\(\.filtered\)[\s\S]*?display: none !important/);
  assert.match(css, /\.grandTotal\s*\{[^}]*background: #131416/);
  assert.match(css, /\.quantity\s*\{[^}]*border-left:/);
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\) minmax\(52px, auto\) !important/);
});

test("compact actions preserve canonical review, decision checks and legacy permissions", () => {
  const compact = panel.slice(panel.indexOf('if(compactFooter&&surface==="review")'),panel.indexOf('return <section className={styles.root}'));
  assert.match(compact, /data.canAct&&!choice/);
  assert.match(compact, /disabled=\{!data.signatureVersion\}/);
  assert.match(compact, /choice&&<div className=\{styles.compactConfirm\}>\{documentDetails\}\{confirmation\}/);
  assert.match(compact, /data.canResubmit&&!choice/);
  assert.match(panel, /if\(busy\|\|!confirmed\|\|!data\?\.request\|\|!choice\)return/);
  assert.match(panel, /signature.version!==data.signatureVersion/);
  assert.match(panel, /revision:operation==="resubmit"\?data.currentRevision:data.request.documentRevision/);
  assert.match(panel, /\["return","reject"\]\.includes\(choice\)&&!reason.trim\(\)/);
  assert.match(modal, /legacy && permissions.approve/);
  assert.match(modal, /permissions.bulk_approve && legacy/);
  assert.match(modal, /permissions.quantity \|\| \(legacy && permissions.approve\)/);
});

test("approved footer is displayed only for a server-verified current approval and actual signers", () => {
  assert.match(panel, /status==="approved"&&r\?\.verifiedCurrentApproval===true/);
  assert.match(panel, /r.decisions.filter\(d=>d.decision==="approve"\).map\(d=>d.actorName\)/);
  assert.match(panel, /status==="approved"\?"Re-approval required"/);
});
