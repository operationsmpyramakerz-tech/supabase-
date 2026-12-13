// Both pages use the existing Warehouse Orders access, member visibility and APIs.
import { HANDOFF_WORKSPACE_TABS } from "./order-handoff-view.mjs";

export const WAREHOUSE_ORDER_PAGES = Object.freeze([
  Object.freeze({ key: "request-products", label: "Request Products", icon: "shopping-cart", route: "/next/warehouse-orders/request-products", tabGroup: "warehouse" }),
  Object.freeze({ key: "withdraw-products", label: "Withdraw Products", icon: "log-out", route: "/next/warehouse-orders/withdraw-products", tabGroup: "warehouseReturns" }),
]);

export function warehousePageForPath(value) {
  const path = String(value ?? "").replace(/\/+$/, "").replace(/^\/next(?=\/)/, "");
  return WAREHOUSE_ORDER_PAGES.find(page => page.route.slice(5) === path) || null;
}

export function warehouseInitialTab(page, value) {
  const tab = Array.isArray(value) ? value[0] : value;
  const tabs = HANDOFF_WORKSPACE_TABS[page.tabGroup];
  return tabs.find(entry => entry.key === tab)?.key || tabs[0].key;
}

export function warehouseLegacyDestination(searchParams = {}) {
  const { tab, ...rest } = searchParams || {};
  const requestedTab = Array.isArray(tab) ? tab[0] : tab;
  const page = WAREHOUSE_ORDER_PAGES.find(entry =>
    HANDOFF_WORKSPACE_TABS[entry.tabGroup].some(item => item.key === requestedTab)
  ) || WAREHOUSE_ORDER_PAGES[0];
  const values = new URLSearchParams();
  if (requestedTab && warehouseInitialTab(page, requestedTab) === requestedTab) values.set("tab", requestedTab);
  for (const [name, value] of Object.entries(rest)) {
    if (value == null) continue;
    for (const item of Array.isArray(value) ? value : [value]) values.append(name, String(item));
  }
  const query = values.toString();
  return `${page.route.slice(5)}${query ? `?${query}` : ""}`;
}
