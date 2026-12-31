// Four display stages. This policy does not drive tabs, grant permissions, or
// change any approval, Warehouse preparation, receipt or delivery data.
export const ORDER_PROGRESS_STEPS = Object.freeze([
  { icon: "eye", label: "Under Supervision" },
  { icon: "activity", label: "In Progress" },
  { icon: "truck", label: "Shipping" },
  { icon: "home", label: "Delivered" },
]);

const text = value => String(value ?? "").trim();
const normal = value => text(value).toLowerCase().replace(/[^a-z0-9]/g, "");
const quantity = value => text(value) !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
const zero = n => Math.abs(n) < 0.0000005;
const notApproved = new Set(["pendingaccounts", "reviewpending", "invalid"]);
const inWarehouse = new Set(["warehousereview", "preparing", "ready"]);
const terminal = new Set(["arrived", "delivered", "received"]);
const inTransit = new Set(["shipped", "shipping", "ontheway", "delivering", "partiallydelivered", "partiallyreceived"]);

export function isProductFulfillment(type) {
  return ["requestproducts", "withdrawproducts"].includes(normal(type));
}

export function isProposalFulfillment(row) {
  return Boolean(text(row?.source_proposal_id ?? row?.sourceProposalId)
    || /^created\s+from\s+proposal\s*:/i.test(text(row?.issue_description ?? row?.issueDescription)));
}

function excluded(row) {
  return ["archive", "archived"].includes(normal(row.status))
    || [row.sv_approval ?? row.svApproval ?? row.approval, row.operations_approval ?? row.operationsApproval]
      .some(value => normal(value).startsWith("reject"))
    || Boolean(text(row.rejected_reason ?? row.rejectedReason));
}
const received = row => quantity(row.quantity_received_by_operations ?? row.quantityReceived);

// A terminal row can still have an outstanding balance after a partial
// delivery. In particular, do not take the highest status among components.
function completelyDelivered(row) {
  if (!terminal.has(normal(row.status))) return false;
  const remaining = quantity(row.quantity_remaining ?? row.quantityRemaining);
  if (remaining !== null) return zero(remaining);
  const requested = quantity(row.quantity_edited_by_supervisor ?? row.quantityEditedBySupervisor
    ?? row.quantityEdited ?? row.quantity_requested ?? row.quantityRequested ?? row.quantity_progress ?? row.quantity);
  const collected = received(row);
  if (requested !== null && collected !== null) return zero(Math.abs(requested) - Math.abs(collected));
  // Older imports can have a terminal status without quantity bookkeeping.
  return true;
}

export function productFulfillmentStage(rows, state, { historicalDelivery = false } = {}) {
  const handoff = normal(state);
  if (notApproved.has(handoff)) return 1;
  if (historicalDelivery === true || handoff === "withdrawalclosed") return 4;
  if (["withdrawalreceiving","withdrawalreceived"].includes(handoff)) return 3;
  if (handoff === "withdrawalpickup") return 2;
  const active = (Array.isArray(rows) ? rows : []).filter(row => !excluded(row));
  if (active.length > 0 && active.every(completelyDelivered)) return 4;
  if (handoff === "collected" || active.some(row => {
    const status = normal(row.status);
    return terminal.has(status) || inTransit.has(status) || !zero(received(row) ?? 0);
  })) return 3;
  if (inWarehouse.has(handoff)) return 2;
  // Orders Review alone also writes raw "In progress"; it is not evidence
  // that Accounts approved this revision or released it to Warehouse.
  return 1;
}

// Whole-order detail stage takes priority over whichever rows this tab shows.
export function orderDetailsProgressStage(group, legacyStage = 1) {
  if (!isProductFulfillment(group?.orderType) || group?.items?.some(isProposalFulfillment)) return legacyStage;
  const rows = group?.items || [];
  const stage = rows.find(item => [1, 2, 3, 4].includes(item.orderProgressStage))?.orderProgressStage;
  if (stage) return stage;
  const handoff = rows.find(item => item?.handoffState)?.handoffState;
  // The full snapshot could not be checked; a filtered subset cannot certify
  // final delivery. The nonterminal indications still have local evidence.
  return Math.min(3, productFulfillmentStage(rows, handoff));
}
