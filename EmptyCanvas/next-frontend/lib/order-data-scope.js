import "server-only";
import { select } from "./supabase-rest";
import { loadRawOrderRowsByIds } from "./order-details-data";
import { orderScopeMemberId, readOrderPageMembers } from "./order-page-member-server";
import { intersectOrderOwners, orderMemberPageForAction } from "./order-page-member-policy.mjs";
import { orderScopeFor, ownerInOrderScope } from "./order-data-scope.mjs";

function deny(message, status = 403) {
  const error = new Error(message);
  error.status = status;
  throw error;
}
function clean(v) { return String(v ?? "").trim(); }

// One lookup per request; never treat an unavailable Team table as global access.
async function resolveBaseOrderScope(account, key) {
  const scope = orderScopeFor(account, key);
  if (scope === null || scope === "all") return { scope, visibleIds: [] };
  if (scope === "none") deny("This order action is not permitted.");
  const self = clean(account.teamMemberId || account.userSupabaseId);
  if (!self) deny("Order owner identity could not be verified.", 503);
  if (scope === "own") return { scope, visibleIds: [self] };
  let links;
  try {
    links = await select("erp_member_scope_team_links", {
      select: "visible_member_id",
      manager_member_id: `eq.${self}`,
      limit: "5000",
    }, { profileName: "orders.scope-team-links" });
  } catch {
    deny("Order team relationships could not be verified.", 503);
  }
  if (!Array.isArray(links) || links.length >= 5000) deny("Order team relationships could not be verified.", 503);
  return {
    scope,
    visibleIds: [...new Set([self, ...links.map(link => clean(link.visible_member_id)).filter(Boolean)])],
  };
}

export async function resolveOrderScope(account = {}, key = "", selection) {
  const base = await resolveBaseOrderScope(account,key);
  const page = orderMemberPageForAction(key);
  if (!page || !["orders.my","orders.operations","orders.maintenance"].includes(page)) return base;
  const member = orderScopeMemberId(account);
  if (!member) deny("Order visibility identity could not be verified.",503);
  const rule = selection === undefined ? await readOrderPageMembers(member,page) : selection;
  if (!rule?.enabled) return base;
  // Selected users grant read visibility in legacy Current Orders, but do
  // not grant permission to edit or receive orders on another's behalf.
  if (base.scope === null && page === "orders.my" && !["view","view_details","history","export"].includes(key.slice(page.length+1))) {
    return intersectOrderOwners({scope:"own",visibleIds:[member]},rule.memberIds);
  }
  return intersectOrderOwners(base,rule.memberIds);
}

export function visibleOrderRow(row, resolved) {
  return ownerInOrderScope(row, resolved?.scope ?? null, resolved?.visibleIds || []);
}

// All requested components must belong to the permitted scope; do not filter
// the list before modifying it (which could silently perform partial updates).
export async function assertOrderIdsInScope(account, permissionKey, requestedIds) {
  const resolved = await resolveOrderScope(account, permissionKey);
  if (resolved.scope === null) return;
  const ids = [...new Set((Array.isArray(requestedIds) ? requestedIds : [requestedIds])
    .map(clean).filter(Boolean))];
  if (!ids.length || ids.length > 5000) deny("Invalid order component count.", 400);
  // Combined Excel exports can legitimately select thousands of components.
  // Verify in bounded batches rather than trimming IDs and accidentally
  // authorizing an unchecked tail of the request.
  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);
    const rows = await loadRawOrderRowsByIds(batch);
    const found = new Map((Array.isArray(rows) ? rows : []).map(row => [clean(row.id), row]));
    if (batch.some(id => !found.has(id))) deny("Order components could not be found.", 404);
    if (batch.some(id => !visibleOrderRow(found.get(id), resolved))) deny("Order is outside your permitted data scope.");
  }
}

export async function orderUiScopePolicy(account, featureKeys = {}) {
  const member=orderScopeMemberId(account);
  const pages=[...new Set(Object.values(featureKeys).map(orderMemberPageForAction).filter(Boolean))];
  const selections=new Map(await Promise.all(pages.map(async page=>[page,member?await readOrderPageMembers(member,page):null])));
  const perAction=Object.fromEntries(await Promise.all(Object.entries(featureKeys).map(async ([action,key])=>{
    if(orderScopeFor(account,key)==="none") return [action,{scope:"none",visibleIds:[]}];
    return [action,await resolveOrderScope(account,key,selections.get(orderMemberPageForAction(key)))];
  })));
  const configured=Object.entries(perAction).filter(([,rule])=>rule.scope!==null);
  return configured.length ? { self:member,
    visibleIds: [...new Set(configured.flatMap(([,rule])=>rule.visibleIds))],
    scopes:Object.fromEntries(configured.map(([action,rule])=>[action,rule.scope])),
    idsByAction:Object.fromEntries(configured.map(([action,rule])=>[action,rule.visibleIds])) } : null;
}
