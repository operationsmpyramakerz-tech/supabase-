// Server-side argument validation, shared by future module-specific adapters.
// This is not a user-facing permission check. No request body may supply the
// verified actor, selectors, material snapshot, workflow or owner.
import { signatureMemberId, signatureVersion } from "./signature-image-policy.mjs";

const invalid = message => Object.assign(new Error(message), { status: 400 });
const check = (condition, message) => { if (!condition) throw invalid(message); };
const member = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
function id(value) {
  check(value !== null, "Approval request ID is required.");
  return signatureVersion(value);
}

export function approvalActor(account, verifiedDisplayName) {
  const actorMemberId = signatureMemberId(account);
  const actorName = typeof verifiedDisplayName === "string" ? verifiedDisplayName.trim() : "";
  check(actorName.length >= 1 && actorName.length <= 160, "Verified actor name is required.");
  return { p_actor_member_id: actorMemberId, p_actor_name: actorName };
}

function selector(target) {
  check(object(target) && typeof target.actionKey === "string" && /^[a-z][a-z0-9_.-]{2,95}$/.test(target.actionKey)
    && typeof target.subjectKey === "string" && /^[A-Za-z0-9:_.-]{1,160}$/.test(target.subjectKey), "Invalid approval target.");
  return { p_action_key: target.actionKey, p_subject_key: target.subjectKey };
}

function material(target) {
  check(member(target.ownerMemberId) && object(target.materialSnapshot), "A trusted owner and material snapshot are required.");
  check(Buffer.byteLength(JSON.stringify(target.materialSnapshot), "utf8") <= 262144, "Approval document is too large.");
  return { owner: target.ownerMemberId, document: target.materialSnapshot };
}

function workflow(policy) {
  check(object(policy) && ["single", "sequential", "parallel"].includes(policy.mode)
    && Array.isArray(policy.approvers) && policy.approvers.length >= 1 && policy.approvers.length <= 30, "Invalid approval workflow.");
  const seen = new Set();
  const approvers = policy.approvers.map(a => {
    check(object(a) && member(a.memberId) && !seen.has(a.memberId), "Approvers must be unique verified members.");
    seen.add(a.memberId);
    check(a.label === undefined || (typeof a.label === "string" && a.label.length <= 120), "Invalid approver label.");
    return { memberId: a.memberId, label: a.label ?? "" };
  });
  const result = { mode: policy.mode, approvers };
  if (policy.policyRevision !== undefined) {
    check(typeof policy.policyRevision === "string" && policy.policyRevision.length <= 100, "Invalid policy revision.");
    result.policyRevision = policy.policyRevision;
  }
  return result;
}

// Build internal RPC arguments. The future module transaction must derive the
// source snapshot under locks. Do not expose a generic approval write endpoint.
export function approvalStartArgs({ account, verifiedDisplayName, target, policy, expectedRequestId = null, operation = "submit" }) {
  const s = selector(target), m = material(target);
  check(["submit", "reconcile"].includes(operation), "Invalid approval operation.");
  if (operation === "reconcile") check(expectedRequestId !== null, "A tracked request is required for reconciliation.");
  return { ...s, ...approvalActor(account, verifiedDisplayName), p_owner_member_id: m.owner,
    p_document: m.document, p_workflow: workflow(policy), p_expected_request_id: signatureVersion(expectedRequestId), p_operation: operation };
}

export function approvalDecisionArgs({ account, verifiedDisplayName, target, requestId, confirmation }) {
  const s = selector(target), m = material(target);
  check(object(confirmation) && ["approve", "return", "reject"].includes(confirmation.decision) && confirmation.confirmed === true, "Explicit decision confirmation is required.");
  check(typeof confirmation.documentRevision === "string" && /^[a-f0-9]{64}$/.test(confirmation.documentRevision), "Reload the document before deciding.");
  const approving = confirmation.decision === "approve";
  const reason = approving ? null : typeof confirmation.reason === "string" ? confirmation.reason.trim() : "";
  if (!approving) check(reason.length >= 1 && reason.length <= 2000, "A reason is required.");
  return { ...s, ...approvalActor(account, verifiedDisplayName), p_request_id: id(requestId),
    p_decision: confirmation.decision, p_reason: reason, p_confirmed: true,
    p_expected_document_revision: confirmation.documentRevision,
    p_expected_signature_version: approving ? signatureVersion(confirmation.signatureVersion ?? null) : null,
    p_current_owner_member_id: m.owner, p_current_document: m.document };
}

export function approvalDetailsArgs({ account, target, requestId, includeDocument = false, includeSignatures = false, checkCurrent = false }) {
  const s = selector(target), m = checkCurrent ? material(target) : null;
  return { ...s, p_request_id: id(requestId), p_actor_member_id: signatureMemberId(account),
    p_include_document: includeDocument === true, p_include_signatures: includeSignatures === true,
    p_current_owner_member_id: m?.owner ?? null, p_current_document: m?.document ?? null };
}

export function approvalQueueArgs({ account, scope = "all", status = "all", beforeId = null, limit = 30 }) {
  check(["all","assigned","owned"].includes(scope) && ["all","pending","approved","returned","rejected","superseded"].includes(status), "Invalid approval queue filter.");
  check(Number.isInteger(limit) && limit >= 1 && limit <= 50, "Invalid approval queue size.");
  return { p_actor_member_id: signatureMemberId(account), p_scope: scope, p_status: status,
    p_before_id: signatureVersion(beforeId), p_limit: limit };
}
