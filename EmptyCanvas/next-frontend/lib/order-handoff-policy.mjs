export const HANDOFF_LABELS = Object.freeze({
  warehouse_review: "Warehouse Review",
  pending_accounts: "Pending Accounts",
  preparing: "Preparing in Warehouse",
  ready: "Ready for Pickup",
  review_pending: "Awaiting Orders Review",
  invalid: "Review order data",
  unavailable: "Handoff status unavailable",
  collected: "Collected",
});
export function orderHandoffState(group) {
  if (!group || (group.stage > 2 && !group.items?.some(item => item.managedPreparation))) return "";
  const type = String(group.orderType || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!["requestproducts", "withdrawproducts"].includes(type)) return "";
  const state = group.items?.find(item => item?.handoffState)?.handoffState;
  return state === "legacy" || state === "not_applicable" ? "" : state || "unavailable";
}
export function canStartOperationsReceipt(group) {
  const state = orderHandoffState(group);
  if (group?.items?.some(item=>item.managedPreparation)) return state === "ready" && group.items.some(item=>Number(item.warehouseReadyQty)>0);
  return !state || state === "ready" || state === "collected";
}

// A prepared order exposes a smaller pickup balance than its requested balance.
export function operationsPickupQuantity(item, remaining) {
  if (!item?.managedPreparation) return remaining;
  const sign=Number(remaining)<0?-1:1;
  return sign*Math.max(0,Math.min(Math.abs(Number(remaining)||0),Number(item.warehouseReadyQty)||0));
}
