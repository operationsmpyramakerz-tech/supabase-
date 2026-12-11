// Keep base access and the detailed switches independent. Only a real,
// enabled Procurement Page Access row can grant permissions, even for admins.
export const PROCUREMENT_ACTIONS = Object.freeze([
  "view", "view_details", "mark_purchased", "export", "history", "view_creator",
]);

export function procurementPermissions(account, featureAllowed) {
  const rows = Array.isArray(account?.pageAccess?.pages) ? account.pageAccess.pages : [];
  const access = rows.filter(row => row.pageKey === "procurement-orders" &&
    row.routePath === "/next/procurement-orders" && row.isEnabled === true);
  const base = access.some(row => ["view", "edit", "admin"].includes(row.accessLevel));
  const edit = access.some(row => ["edit", "admin"].includes(row.accessLevel));
  return Object.fromEntries(PROCUREMENT_ACTIONS.map(action => [
    action,
    featureAllowed(account, `orders.procurement.${action}`, {
      legacyAllowed: action === "mark_purchased" ? edit : base,
    }),
  ]));
}

// List-only members must not get hidden details in the network response.
export function procurementOrderForViewer(order, permissions, safeUrl) {
  const { referralId, orderNumber, state, revision, sentAt, purchasedAt, receivedAt,
    delivery, priority, requesterName, items } = order;
  const card = { referralId, orderNumber, state, purchasedAt, requesterName };
  if (!permissions?.view_details) return card;
  return { ...card, revision, sentAt, receivedAt, delivery, priority,
    items: (Array.isArray(items) ? items : []).map(({ id, name, code, url, qty }) => ({
      id, name, code, url: safeUrl(url), qty,
    })),
  };
}
