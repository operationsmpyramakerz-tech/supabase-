import { HANDOFF_LABELS } from "./order-handoff-policy.mjs";

// Tab order determines the initial status on both server and client. Keep the
// internal "all" filter in the order lookup API for details/history/exports,
// but never offer it as a tab in these two workspaces.
export const HANDOFF_WORKSPACE_TABS = Object.freeze({
  accounts: [
    { key: "pending_accounts", label: "Pending", icon: "pause-circle" },
    { key: "approved", label: "Approved", icon: "check-circle" },
  ],
  warehouse: [
    { key: "preparing", label: "To Prepare", icon: "package" },
    { key: "ready", label: "Ready", icon: "check-circle" },
    { key: "collected", label: "Collected", icon: "truck" },
  ],
  warehouseReturns: [
    { key: "withdrawal_receiving", label: "Incoming Returns", icon: "log-out" },
    { key: "withdrawal_received", label: "Returns Received", icon: "check-circle" },
  ],
});

// The Accounts workspace reflects its OWN approval, not a later department's
// fulfillment status. The workflow state remains unchanged for all decisions.
export function handoffDisplayState(state, mode) {
  if (mode === "accounts" && ["preparing", "ready", "collected"].includes(state)) return "approved";
  return state;
}

export function handoffDisplayLabel(state, mode) {
  const display = handoffDisplayState(state, mode);
  if (display === "withdrawal_receiving") return "Awaiting Warehouse Receipt";
  if (display === "withdrawal_received") return "Warehouse Received";
  if (display === "withdrawal_closed") return "Delivered";
  return display === "approved" ? "Approved" : HANDOFF_LABELS[display] || display;
}
