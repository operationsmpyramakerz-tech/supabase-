// History is an append-only view of actual recorded actions, not inferred stages.
export const ORDER_HISTORY_ACTIONS = Object.freeze({
  created: ["Order created", "shopping-cart", "neutral"],
  submitted: ["Submitted for review", "eye", "neutral"],
  resubmitted: ["Resubmitted for review", "repeat", "neutral"],
  superseded: ["Approval revision replaced", "edit-2", "warning"],
  signed: ["Signed by reviewer", "file-text", "success"],
  approved: ["Orders Review approved", "check-circle", "success"],
  returned: ["Returned for revision", "rotate-ccw", "warning"],
  rejected: ["Order rejected", "x-circle", "danger"],
  accounts_approved: ["Accounts approved", "check-circle", "success"],
  procurement_referred: ["Sent to Procurement", "package", "neutral"],
  procurement_purchased: ["Purchase recorded", "shopping-cart", "success"],
  procurement_received: ["Received by Warehouse", "check-circle", "success"],
  procurement_edited: ["Procurement quantities edited", "edit-2", "neutral"],
  procurement_deleted: ["Procurement referral deleted", "archive", "danger"],
  procurement_archived: ["Procurement referral archived", "archive", "neutral"],
  procurement_restored: ["Procurement referral restored", "rotate-ccw", "neutral"],
  warehouse_assessed: ["Warehouse availability reviewed", "package", "neutral"],
  warehouse_ready: ["Ready for pickup", "package", "success"],
  collected: ["Collected by Operations", "truck", "success"],
  invalidated: ["Handoff approval reset", "rotate-ccw", "warning"],
  operations_approved: ["Approved by Operations", "check-circle", "success"],
  operations_rejected: ["Rejected by Operations", "x-circle", "danger"],
  received: ["Received by Operations", "truck", "success"],
  received_remaining: ["Additional components received", "truck", "success"],
  delivery_recorded: ["Delivery recorded", "check-circle", "success"],
  technical_visit: ["Technical visit requested", "tool", "neutral"],
  maintenance_logged: ["Maintenance log saved", "clipboard", "success"],
  maintenance_completed: ["Maintenance completed", "check-circle", "success"],
  edited: ["Order edited", "edit-2", "neutral"],
  archived: ["Order archived", "archive", "neutral"],
  components_archived: ["Components archived", "archive", "neutral"],
  components_restored: ["Components restored", "rotate-ccw", "neutral"],
  restored: ["Order restored", "rotate-ccw", "neutral"],
  stock_sent: ["Sent to Stock", "package", "success"],
  withdrawal_created: ["Withdrawal created", "repeat", "neutral"],
  delivery_created: ["Delivery order created", "repeat", "neutral"],
});
export const OPERATIONS_HISTORY_ACTION = Object.freeze({
  "mark-shipped": "received", "receive-remaining": "received_remaining",
  "mark-arrived": "delivery_recorded", "edit-save": "edited",
  archive: "archived", unarchive: "restored", "send-to-stock": "stock_sent",
  create: "created",
  "create-withdrawal": "withdrawal_created", "create-delivery": "delivery_created",
  "log-maintenance": "maintenance_logged",
});
export function validHistoryNumber(value) {
  return /^[1-9]\d{0,9}$/.test(String(value ?? ""));
}
export function successfulHistoryAction(action, result, maintenance = false) {
  if (!result || result.ok === false || result.success === false ||
      (Array.isArray(result.failed) && result.failed.length > 0) ||
      (result.ok !== true && result.success !== true)) return null;
  if (action === "approval") {
    const decision = String(result.decision || "").toLowerCase();
    return decision === "approved" ? "operations_approved" : decision === "rejected" ? "operations_rejected" : null;
  }
  if (maintenance && action === "mark-shipped") return "technical_visit";
  if (maintenance && action === "mark-arrived") return "maintenance_completed";
  return OPERATIONS_HISTORY_ACTION[action] || null;
}
export function historyEvents(payload) {
  if (!Array.isArray(payload?.events)) return [];
  return payload.events.filter(event =>
    event && Object.hasOwn(ORDER_HISTORY_ACTIONS, event.action) &&
    typeof event.id === "string" &&
    (Number.isFinite(Date.parse(event.at)) ||
      (event.id === "archive-current" && event.action === "archived" && event.at === null))
  ).sort((a,b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
}
