import { HANDOFF_LABELS } from "./order-handoff-policy.mjs";

// The Accounts workspace reflects its OWN approval, not a later department's
// fulfillment status. The workflow state remains unchanged for all decisions.
export function handoffDisplayState(state, mode) {
  if (mode === "accounts" && ["preparing", "ready", "collected"].includes(state)) return "approved";
  return state;
}

export function handoffDisplayLabel(state, mode) {
  const display = handoffDisplayState(state, mode);
  return display === "approved" ? "Approved" : HANDOFF_LABELS[display] || display;
}
