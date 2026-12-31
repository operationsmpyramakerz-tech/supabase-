import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APPROVAL_WORKFLOW_PAGES, approvalWorkflowPageFor } from "../lib/users-center-approval-workflows.mjs";

const read = path => readFileSync(new URL("../"+path, import.meta.url), "utf8");

test("ordinary order reviews omit separate workflow settings; remaining actions stay attached once", () => {
  const sql = read("sql/2026-11-30-signature-approval-settings-v1.sql")
    .split("ON CONFLICT")[0] + read("sql/2026-11-30-pr-approval-pilot-v1.sql").split("ON CONFLICT")[0];
  const actions = [...sql.matchAll(/\('([a-z_.]+)'\s*,\s*'[^']+'\s*,\s*'[^']+'\s*,\s*\d+\)/g)].map(match=>match[1]).sort();
  const mapped = APPROVAL_WORKFLOW_PAGES.flatMap(page=>page.actions).sort();
  assert.deepEqual(mapped, actions.filter(action=>!["orders.review.withdraw_products","orders.review.request_maintenance"].includes(action)));
  assert.equal(new Set(mapped).size, 8);
  assert.deepEqual(approvalWorkflowPageFor({routePath:"/next/orders-review"}).actions,
    ["orders.review.request_products"]);
  assert.equal(approvalWorkflowPageFor({routePath:"/next/orders-review"}).title,"Order Amendments");
  assert.equal(approvalWorkflowPageFor({pageKey:"event-requests"}).key,"events.requests");
  assert.equal(approvalWorkflowPageFor({routePath:"/next/task-management/my-tasks"}).key,"tasks");
  for (const pageKey of ["home", "approval-settings", "accounts-orders", "warehouse-orders", "procurement-orders", "event-calendar", "event-team"]) {
    assert.equal(approvalWorkflowPageFor({pageKey}), null);
  }
});

test("page settings are independent of per-member save; old navigation is removed", () => {
  const dialogs = read("components/users-center/UsersCenterDialogs.jsx");
  assert.match(dialogs,/canManageApprovalWorkflows \? approvalWorkflowPageFor\(pageRow\) : null/);
  assert.match(dialogs,/approvalPage \? <PageApprovalWorkflowSection page=\{approvalPage\}/);
  const editor = read("components/approvals/ApprovalSettingsClient.jsx");
  assert.match(editor,/rules.filter\(row=>page.actions.includes\(row.actionKey\)\)/);
  assert.match(editor,/event.stopPropagation\(\);\n    if\(!draft/);
  assert.match(editor,/settingsRequest\(\{method:"POST",body:JSON.stringify\(draft\)\}\)/);
  assert.doesNotMatch(editor,/usersCenterMutation|memberId:\s*member\.id/);
  assert.match(read("app/approval-settings/page.jsx"),/redirect\("\/users-center"\)/);
  for (const path of ["components/UserProfileMenu.jsx","components/account/AccountClient.jsx","components/approvals/ApprovalCenterClient.jsx"]) {
    assert.doesNotMatch(read(path), /\/next\/approval-settings/);
  }
});

test("managers without directory access only receive the workflow editor",()=>{
  const src=read("app/users-center/page.jsx");
  const fallback=src.slice(src.indexOf("if (gate.status === 403)"),src.indexOf("const [directoryResult"));
  assert.match(fallback,/if \(session.ok && await canOpenWorkflowEditor\(session.account\)\) return <WorkflowOnlyAccess/);
  assert.doesNotMatch(fallback,/usersCenterDirectory|UsersCenterClient/);
});
