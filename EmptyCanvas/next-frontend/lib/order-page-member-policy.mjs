import { featureModuleForPage } from "./users-center-page-feature-map.mjs";

export const MEMBER_SCOPED_ORDER_PAGES = Object.freeze({
  "orders.my": "Current Orders",
  "orders.review": "Orders Review",
  "orders.accounts": "Accounts Orders",
  "orders.warehouse": "Warehouse Orders",
  "orders.operations": "Operations Orders",
  "orders.maintenance": "Maintenance Orders",
  "orders.procurement": "Procurement Orders",
});
export const orderMemberPage = row => {
  const key = featureModuleForPage(row);
  return Object.hasOwn(MEMBER_SCOPED_ORDER_PAGES, key) ? key : null;
};
export const orderMemberPageForAction = action =>
  Object.keys(MEMBER_SCOPED_ORDER_PAGES).find(page=>String(action).startsWith(page+".")) || null;

export function intersectOrderOwners(resolved, selected) {
  if (selected === null) return resolved;
  if (!selected.length) return {scope:"selected",visibleIds:[]};
  return {scope:"selected",visibleIds: resolved.scope === "own" || resolved.scope === "team"
    ? selected.filter(id=>resolved.visibleIds.includes(id)) : selected};
}

export function parseOrderMemberSelection(draft) {
  const keys = draft?.memberIds;
  if (typeof draft?.enabled !== "boolean" || !Array.isArray(keys) || keys.length > 500 ||
      keys.some(id=>typeof id!=="string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) ||
      new Set(keys).size !== keys.length ||
      (draft.revision !== null && (typeof draft.revision!=="string" || !/^[1-9]\d{0,17}$/.test(draft.revision)))) {
    throw Object.assign(new Error("Invalid order visibility settings."),{status:400});
  }
  return {enabled:draft.enabled,memberIds:draft.enabled ? [...keys].sort() : [],revision:draft.revision};
}
