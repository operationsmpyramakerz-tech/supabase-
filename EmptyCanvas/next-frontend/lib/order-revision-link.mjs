// The email link identifies one approval cycle, but never grants access.
const TYPES = Object.freeze({
  "request-products": "Request Products",
  "withdraw-products": "Withdraw Products",
  "request-maintenance": "Request Maintenance",
});

export function parseOrderRevisionLink({ order, type, revision } = {}) {
  if (typeof order !== "string" || !/^ORD-[1-9][0-9]{0,9}$/.test(order)
    || typeof type !== "string" || !Object.hasOwn(TYPES, type)
    || typeof revision !== "string" || !/^[1-9][0-9]{0,18}$/.test(revision)) return null;
  return { order, type, revision, orderNumber: order.slice(4), orderType: TYPES[type] };
}

export function revisionEntryPath({ order, type, revision }) {
  return "/next/orders/revise?" + new URLSearchParams({ order, type, revision });
}

// The existing ShoppingCartClient reads the exact v2 transfer by editKey.
// Do not update cross-order fallback keys or the ordinary shopping draft.
export function storeRevisionEditTransfer(data, link, storageAreas, editKey, now = Date.now()) {
  const products = Array.isArray(data?.products) ? data.products : [];
  const ids = new Set(products.map(item => String(item?.orderRowId ?? "")));
  if (data?.ok !== true || data.revisionEdit !== true || data.orderType !== link.orderType
    || typeof data.editToken !== "string" || !data.editToken
    || !products.length || products.length !== data.count || ids.size !== products.length
    || [...ids].some(id => !/^\d+$/.test(id))) return false;
  const payload = JSON.stringify({
    products, count: products.length, reason: data.reason || "",
    orderType: data.orderType, priorityLevel: data.priorityLevel || "Normal",
    requestedDeliveryDate: data.requestedDeliveryDate || "", editToken: data.editToken,
    revisionEdit: true, source: data.source || "supabase-direct", ts: now,
  });
  for (const storage of storageAreas) {
    try {
      storage.setItem(`shopping_cart:edit_payload:v2:${editKey}`, payload);
      return true;
    } catch { /* Try the next available storage area. */ }
  }
  return false;
}
