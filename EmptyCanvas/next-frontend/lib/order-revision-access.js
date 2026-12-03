import "server-only";

import { rpc } from "./supabase-rest";
import { featureAllowed } from "./feature-permissions-registry";
import { directPageAccessLevel } from "./order-action-auth";

export function revisionViewAllowed(account) {
  const view = { legacyAllowed: false, scopes: ["own", "team", "all"] };
  return Boolean(directPageAccessLevel(account, ["Current Orders"]))
    && Boolean(directPageAccessLevel(account, ["Create New Order"]))
    && featureAllowed(account, "orders.my.view", view)
    && featureAllowed(account, "orders.my.view_details", view)
    && featureAllowed(account, "orders.shopping.view", { legacyAllowed: false });
}

// The approval cycle is the capability. No feature grants are created or changed.
export async function readOrderRevisionAccess(account, ids) {
  const member = String(account?.teamMemberId || account?.userSupabaseId || account?.userId || account?.id || "").trim();
  if (!member || !Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(id => /^\d+$/.test(String(id)))) {
    return { returned: false, canEdit: false };
  }
  let result;
  try {
    result = await rpc("erp_order_revision_access_v1", { p_actor: member, p_ids: ids.map(String) });
  } catch (error) {
    // Deploy SQL first. Older installations retain the ordinary edit path,
    // but a temporary revision grant is never inferred on an RPC failure.
    if (Number(error?.status) === 404 || /PGRST202|Could not find the function|schema cache/i.test(String(error?.message || ""))) {
      return { returned: false, canEdit: false };
    }
    throw error;
  }
  if (result?.returned !== true) return { returned: false, canEdit: false };
  return { ...result, canEdit: result.canEdit === true && revisionViewAllowed(account) };
}
