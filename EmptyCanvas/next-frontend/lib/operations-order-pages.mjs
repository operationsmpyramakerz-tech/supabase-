// Light-mode paint for the Operations Orders list and its loading shell only.
export const OPERATIONS_ORDERS_CANVAS_CLASS = "operations-orders-canvas-gray";
export const OPERATIONS_ORDERS_CANVAS_STYLE = "/next/css/operations-orders-canvas-v1.css?v=events-gray-compact-top-2";

// The three Operations workspaces share one permission set and one workflow.
export const OPERATIONS_ORDER_PAGES = Object.freeze([
  Object.freeze({ key: "request-products", type: "requestproducts", label: "Request Products", icon: "shopping-cart", route: "/next/operations-orders/request-products" }),
  Object.freeze({ key: "withdraw-products", type: "withdrawproducts", label: "Withdraw Products", icon: "log-out", route: "/next/operations-orders/withdraw-products" }),
  Object.freeze({ key: "request-maintenance", type: "requestmaintenance", label: "Request Maintenance", icon: "tool", route: "/next/operations-orders/request-maintenance" }),
]);

export function operationsPageForType(value) {
  const key = String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  return OPERATIONS_ORDER_PAGES.find(page => page.type === key) || null;
}

export function operationsPageForPath(value) {
  const path = String(value ?? "").replace(/\/+$/, "").replace(/^\/next(?=\/)/, "");
  return OPERATIONS_ORDER_PAGES.find(page => page.route.slice(5) === path) || null;
}

// Old bookmarks with a type query continue to work. Never allow query values
// to change the type selected by a canonical workspace path.
export function operationsLegacyDestination(searchParams = {}) {
  const values = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams || {})) {
    if (value == null || ["type", "filterType", "orderTypeKey"].includes(key)) continue;
    for (const entry of Array.isArray(value) ? value : [value]) values.append(key, String(entry));
  }
  const rawType = searchParams.type ?? searchParams.filterType ?? searchParams.orderTypeKey;
  const page = operationsPageForType(Array.isArray(rawType) ? rawType[0] : rawType) || OPERATIONS_ORDER_PAGES[0];
  const query = values.toString();
  return `${page.route.slice(5)}${query ? `?${query}` : ""}`;
}

// Resolve kind from the entire active order, not an arbitrary first row.
// Blank legacy rows inherit an unambiguous type for presentation only.
// Conflicting or unrecognized nonblank types are not guessed.
export function operationsWorkspaceType(items = []) {
  const raw = items.map(item => String(item?.orderType ?? item?.order_type ?? "").trim()).filter(Boolean);
  const pages = raw.map(operationsPageForType);
  if (!pages.length || pages.some(page => !page)) return null;
  return pages.every(page => page.type === pages[0].type) ? pages[0] : null;
}
