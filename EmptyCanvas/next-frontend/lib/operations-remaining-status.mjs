import { orderHandoffState } from "./order-handoff-policy.mjs";
import { isPartiallyDeliveredOrder } from "./order-partial-delivery.mjs";

// Old Approved bookmarks use the strict pickup queue for product workspaces.
// Maintenance remains a review-approved workflow, with no warehouse handoff.
export function operationsTabForType(tab, type) {
  const key = String(tab || "all").trim().toLowerCase();
  const maintenance = String(type || "").toLowerCase().replace(/[^a-z]/g, "") === "requestmaintenance";
  if (key === "approved") return maintenance ? "approved" : "pickup";
  if (key === "remaining") return maintenance ? "approved" : "pickup";
  return key;
}

/**
 * An Arrived/Delivered database status confirms that a receipt was uploaded;
 * it does not prove that the requested quantity was received in full.
 * Keep these two concepts independent so partial deliveries remain outstanding.
 * Archived and maintenance orders keep their original workflow semantics.
 */
export function operationsHasOutstandingQuantity({ stage = 1, hasRemaining = false, maintenance = false } = {}) {
  const step = Number(stage) || 1;
  return step >= 3 && step < 5 && !maintenance && Boolean(hasRemaining);
}

export function operationsMatchesTab(group = {}, tab = "all") {
  const step = Number(group.stage) || 1;
  const outstanding = operationsHasOutstandingQuantity(group);
  switch (String(tab || "all").toLowerCase()) {
    case "all": return step < 5;
    case "archive": return step >= 5;
    // A partially received order must be visible in BOTH buckets: its
    // outstanding components in Pickup and its arrived components in
    // Delivered. The group status must not suppress the arrived portion.
    case "delivered": return step === 4;
    case "remaining": return outstanding;
    case "received": return step < 5 && (step === 3 || Boolean(group.hasShipping)) && (Boolean(group.maintenance) || Boolean(group.hasShipping) || Boolean(group.hasReceived));
    case "pickup":
      if (group.items?.some(item=>item.managedPreparation)) return !group.maintenance && step<5 &&
        group.hasPickupRows !== false && orderHandoffState(group)==="ready" && group.items.some(item=>Number(item.warehouseReadyQty)>0);
      return !group.maintenance && group.hasPickupRows !== false &&
      (outstanding || (step <= 2 && Boolean(group.hasApproved) && orderHandoffState(group) === "ready"));
    case "approved": return step <= 2 && Boolean(group.hasApproved) && Boolean(group.maintenance);
    case "rejected": return false; // historical decisions remain visible in All/Archive only
    default: return false;
  }
}

/**
 * Only show the arrived portion of a mixed order inside Delivered.
 * A legacy fully-arrived component can have no explicit received quantity,
 * so allow a zero remaining quantity if the row itself is Arrived/Delivered.
 * In-progress / shipped rows are never treated as delivered merely because
 * another component of the same order reached that stage.
 */
export function operationsArrivedItemVisible({ stage = 1, received = 0, delivered = 0, remaining = 0 } = {}) {
  if (Number(stage) !== 4) return false;
  const abs = (value) => Math.abs(Number(value) || 0);
  return abs(received) > 1e-9 || abs(delivered) > 1e-9 || abs(remaining) <= 1e-9;
}

// Deleted components in Edit Shopping Cart are retained as Archive rows.
// They must not turn an otherwise active order into a fully archived order.
// Keep all rows only when the entire order is archived. No database writes.
export function operationsActiveOrderRows(items = [], stageOf) {
  const active = items.filter(item => stageOf(item?.status) < 5);
  return active.length ? active : items;
}

// Approval fields can be populated while the persisted workflow is still
// Pending/Under Supervision (e.g. a generated withdrawal). The badge, tab,
// and detail progress must use the same effective pre-shipping stage.
export function operationsEffectiveApprovalStage(stage, hasApproved, hasRejected) {
  const step = Number(stage) || 1;
  return step === 1 && (hasApproved || hasRejected) ? 2 : step;
}

export function operationsApprovalRowMatches(stage, decision, tab) {
  return Number(stage) < 3 && (tab === "approved" || tab === "pickup") && decision === "approved";
}

// A row may contribute to both Pickup and Shipping without changing its
// persisted status or duplicating its received quantity. Initial receipts
// still require approval and group-level warehouse readiness.
export function operationsPickupRowMatches({ stage = 1, decision = "", remaining = 0 } = {}) {
  const step = Number(stage) || 1;
  if (step >= 5 || decision === "rejected" || Math.abs(Number(remaining) || 0) <= 1e-9) return false;
  return step >= 3 || decision === "approved";
}

// In All, a partially delivered order also marks components with a full
// outstanding balance. Keep Pickup, Delivered and Archive quantity views intact.
export function operationsShowFullyOutstandingQuantity({ tab, group, stage, decision, base, received, delivered, remaining } = {}) {
  if (tab !== "all" || !isPartiallyDeliveredOrder(group)) return false;
  if (!operationsPickupRowMatches({ stage, decision, remaining })) return false;
  return [base, received, delivered, remaining].every(Number.isFinite)
    && Math.abs(received) <= 1e-9 && Math.abs(delivered) <= 1e-9
    && Math.abs(base - remaining) <= 1e-9;
}
