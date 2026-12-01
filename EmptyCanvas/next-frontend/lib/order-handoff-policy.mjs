export const HANDOFF_LABELS = Object.freeze({
  pending_accounts: "Pending Accounts",
  preparing: "Preparing in Warehouse",
  ready: "Ready for Pickup",
  review_pending: "Awaiting Orders Review",
  invalid: "Review order data",
  unavailable: "Handoff status unavailable",
  collected: "Collected",
});
export function orderHandoffState(group) {
  if (!group || group.stage > 2) return "";
  const type = String(group.orderType || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!["requestproducts", "withdrawproducts"].includes(type)) return "";
  const state = group.items?.find(item => item?.handoffState)?.handoffState;
  return state === "legacy" || state === "not_applicable" ? "" : state || "unavailable";
}
export function canStartOperationsReceipt(group) {
  const state = orderHandoffState(group);
  return !state || state === "ready" || state === "collected";
}
