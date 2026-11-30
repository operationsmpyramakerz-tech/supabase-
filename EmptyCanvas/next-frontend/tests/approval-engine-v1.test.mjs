import test from "node:test";
import assert from "node:assert/strict";
import { approvalStartArgs, approvalDecisionArgs, approvalDetailsArgs, approvalQueueArgs } from "../lib/approval-engine-policy.mjs";

const account = { teamMemberId: "owner1", userSupabaseId: "wrong" };
const verifiedDisplayName = "Verified name";
const target = { actionKey: "orders.review", subjectKey: "ORD-1", ownerMemberId: "owner1", materialSnapshot: { quantity: 2 } };
const policy = { mode: "sequential", approvers: [{ memberId: "reviewer1", label: "Manager" }, { memberId: "reviewer2" }] };
const base = { account, verifiedDisplayName, target };
const confirmation = { decision: "approve", confirmed: true, documentRevision: "a".repeat(64), signatureVersion: "7", memberId: "fake", actorName: "fake", ownerMemberId: "fake" };

test("server snapshot and authenticated identity cannot be overridden by confirmation fields", () => {
  const args = approvalDecisionArgs({ ...base, requestId: "12", confirmation });
  assert.equal(args.p_actor_member_id, "owner1");
  assert.equal(args.p_actor_name, "Verified name");
  assert.equal(args.p_current_owner_member_id, "owner1");
  assert.deepEqual(args.p_current_document, target.materialSnapshot);
  assert.equal(args.p_expected_signature_version, "7");
  assert.equal(args.p_action_key, target.actionKey);
  assert.equal(args.p_subject_key, target.subjectKey);
  assert.throws(() => approvalDecisionArgs({ ...base, account: {}, requestId: "12", confirmation }));
});
test("require explicit confirmation, exact revision, bigint string IDs, and a reason on rejection", () => {
  const attempt = overrides => approvalDecisionArgs({ ...base, requestId: "12", confirmation: { ...confirmation, ...overrides } });
  assert.throws(() => attempt({ confirmed: "true" }));
  assert.throws(() => attempt({ documentRevision: "invalid" }));
  assert.throws(() => attempt({ signatureVersion: "9223372036854775808" }));
  assert.throws(() => attempt({ decision: "return", reason: " " }));
  assert.throws(() => approvalDecisionArgs({ ...base, requestId: 12, confirmation }));
  const rejected = attempt({ decision: "reject", reason: " incomplete " });
  assert.equal(rejected.p_reason, "incomplete");
  assert.equal(rejected.p_expected_signature_version, null);
});
test("snapshot validated; reject duplicate reviewers, require known request for reconciliation", () => {
  const build = overrides => approvalStartArgs({ ...base, policy, ...overrides });
  assert.equal(build({}).p_workflow.approvers.length, 2);
  assert.throws(() => build({ policy: { mode: "single", approvers: [policy.approvers[0], policy.approvers[0]] } }));
  assert.throws(() => build({ operation: "reconcile" }));
  assert.throws(() => build({ target: { ...target, materialSnapshot: [] } }));
  assert.equal(build({ operation: "reconcile", expectedRequestId: "2" }).p_expected_request_id, "2");
});
test("details are target scoped and images opt-in; list metadata has validated filters", () => {
  const args = approvalDetailsArgs({ ...base, requestId: "12" });
  assert.equal(args.p_include_signatures, false);
  assert.equal(args.p_include_document, false);
  assert.equal(args.p_current_document, null);
  assert.deepEqual(approvalDetailsArgs({ ...base, requestId: "12", checkCurrent: true }).p_current_document, { quantity: 2 });
  assert.equal(approvalQueueArgs({ account }).p_actor_member_id, "owner1");
  assert.throws(() => approvalQueueArgs({ account, scope: "admin" }));
  assert.throws(() => approvalQueueArgs({ account, limit: 51 }));
});
