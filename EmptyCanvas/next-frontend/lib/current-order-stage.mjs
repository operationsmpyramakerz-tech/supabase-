// Shared classification for Current Orders only. No mutation or permission
// decisions are made here. Always pass the complete set of lines for one order.
export const CURRENT_ORDER_TABS = Object.freeze([
  { key: "pending-approval", label: "Pending Approval", icon: "eye" },
  { key: "in-progress", label: "In Progress", icon: "activity" },
  { key: "done", label: "Done", icon: "check-circle" },
  { key: "rejected", label: "Rejected", icon: "x-circle" },
  { key: "archive", label: "Archive", icon: "archive" },
]);
export const DEFAULT_CURRENT_ORDER_TAB = "in-progress";
const tabKeys = new Set(CURRENT_ORDER_TABS.map(tab => tab.key));
const exceptions = new Set(["rejected", "archive"]);
const legacy = new Map([
  ["under-supervision", "pending-approval"], ["approved", "in-progress"],
  ["remaining", "in-progress"], ["shipped", "in-progress"], ["arrived", "done"],
]);
export const isCurrentOrderExceptionTab = tab => exceptions.has(tab);
export const isCurrentOrderLegacyTab = tab => legacy.has(tab) || tab === "all";
export function normalizeCurrentOrderTab(value) {
  const tab = String(value ?? "").trim().toLowerCase();
  return tabKeys.has(tab) ? tab : legacy.get(tab) || DEFAULT_CURRENT_ORDER_TAB;
}

const text = value => String(value ?? "").trim();
const key = value => text(value).toLowerCase().replace(/[^a-z0-9]/g, "");
const amount = value => text(value) !== "" && Number.isFinite(Number(value)) ? Math.abs(Number(value)) : null;
const epsilon = 0.0000005;
const terminal = new Set(["arrived", "delivered", "received", "completed", "done"]);
const moving = new Set(["shipping", "shipped", "delivering", "ontheway", "partiallydelivered", "partiallyreceived"]);
const archived = row => ["archive", "archived"].includes(key(row.status));
const rejected = row => ["rejected", "declined"].includes(key(row.status))
  || [row.svApproval, row.operationsApproval].some(value => key(value).includes("reject"))
  || Boolean(text(row.rejectedReason));
const approved = row => [row.svApproval, row.operationsApproval].some(value => key(value) === "approved");
const purchasedStage = new Map([["waiting", "Awaiting Purchase"], ["incoming", "Purchased · Awaiting Warehouse"]]);

function lineQuantities(row) {
  const base = amount(row.quantityEditedBySupervisor ?? row.quantity ?? row.quantityRequested);
  const picked = amount(row.quantityReceived);
  const remaining = amount(row.quantityRemaining);
  const final = terminal.has(key(row.status));
  // Quantity received by Operations is not proof of delivery to the requester.
  const delivered = final && base !== null
    ? Math.min(base, remaining !== null ? Math.max(base - remaining, 0) : picked ?? base)
    : 0;
  return {
    base: base ?? 0,
    delivered,
    complete: final && (remaining !== null ? remaining < epsilon
      : base === null || picked === null || picked + epsilon >= base),
  };
}

export function classifyCurrentOrder(items) {
  const rows = Array.isArray(items) ? items : [];
  const result = (tab, label, tone = "neutral", extra = {}) => ({ tab, label, tone, ...extra });
  const pending = label => result("pending-approval", label, "pending");
  const inProgress = label => result("in-progress", label, "progress");
  const active = rows.filter(row => !archived(row));
  if (rows.length && !active.length) return result("archive", "Archived", "archive");
  const work = active.filter(row => !rejected(row));
  if (active.length && !work.length) return result("rejected", "Rejected", "rejected");
  const snapshot = rows.find(row => row.currentStageSnapshot)?.currentStageSnapshot || {};
  const handoff = key(snapshot.state);
  const type = key(work[0]?.orderType);
  const maintenance = type === "requestmaintenance";
  const withdrawal = type === "withdrawproducts";
  const approvalRecorded = work.some(approved);
  const shipping = work.some(row => moving.has(key(row.status)));
  const quantities = work.map(lineQuantities);

  if (work.some(row => ["returnedforrevision", "revisionrequested", "needsrevision"].includes(key(row.status)))) {
    return pending("Returned for Revision");
  }
  if (handoff === "reviewpending") return pending("Under Review");
  if (handoff === "warehousereview") return inProgress("Warehouse Review");
  if (handoff === "pendingaccounts") return pending("Awaiting Accounts");
  if (handoff === "invalid") return pending("Needs Review");
  if (withdrawal && handoff === "withdrawalclosed") return result("done", "Delivered to Warehouse", "done");
  if (withdrawal && handoff === "withdrawalreceiving") return inProgress("Awaiting Warehouse Receipt");
  if (withdrawal && handoff === "withdrawalreceived") return inProgress("Warehouse Received · Awaiting Close");
  if (withdrawal && handoff === "withdrawalpickup") return inProgress("Awaiting Operations Pickup");

  const complete = work.length > 0 && (maintenance
    ? work.every(row => terminal.has(key(row.status))) : quantities.every(line => line.complete));
  if (complete) return result("done", maintenance ? "Maintenance Completed" : "Delivered", "done");
  if (maintenance) {
    if (shipping) return inProgress("Ready for Delivery");
    if (approvalRecorded || work.some(row => ["inprogress", "approved"].includes(key(row.status)))) return inProgress("Maintenance in Progress");
    return pending("Under Review");
  }

  const phase = purchasedStage.get(snapshot.procurement) ||
    (handoff === "ready" ? "Ready for Pickup" :
      handoff === "preparing" ? "Preparing in Warehouse" :
      shipping || handoff === "collected" ? "Shipping" : "");
  const delivered = quantities.reduce((sum, line) => sum + line.delivered, 0);
  const total = quantities.reduce((sum, line) => sum + line.base, 0);
  if (!withdrawal && (delivered > epsilon || work.some(row => key(row.status) === "partiallydelivered"))) {
    return result("in-progress", "Partially Delivered", "pending", {
      detail: phase || "Remaining Items Pending",
      ...(total > delivered && delivered > epsilon ? { delivered, total } : {}),
    });
  }
  if (phase) return inProgress(phase);
  if (work.some(row => terminal.has(key(row.status)))) return inProgress("Remaining Items Pending");
  if (handoff === "notapplicable" && approvalRecorded) return inProgress("Awaiting Processing");
  if (withdrawal && approvalRecorded) return inProgress("Awaiting Operations Pickup");
  if (type === "requestproducts" && approvalRecorded) {
    return handoff === "unavailable" || !handoff ? pending("Approval Status Unavailable") : pending("Awaiting Accounts");
  }
  return pending("Under Review");
}
