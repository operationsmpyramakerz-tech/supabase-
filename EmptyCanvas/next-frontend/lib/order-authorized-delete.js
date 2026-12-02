import "server-only";
import { rpc } from "./supabase-rest";
import { buildAtomicOrderActionRequest } from "./order-atomic-policy.mjs";

const text = value => String(value ?? "").trim();
const error = (message, status) => Object.assign(new Error(message), { status });

// Caller already verified the authenticated account, page/action permission
// and every selected component's data scope. The RPC verifies the complete
// snapshot and explicit grant again before permitting deletion of signed rows.
export async function deleteAuthorizedOrder({ account, rows, permission, atomic = false }) {
  const actorId = text(account?.teamMemberId || account?.userSupabaseId || account?.id);
  const actorName = text(account?.name || account?.username);
  if (!actorId || !actorName) throw error("Verified delete actor is unavailable. Sign in again.", 503);
  let request;
  try {
    request = buildAtomicOrderActionRequest({
      action: "delete", ids: rows.map(row => text(row.id)), rows, orderNumber: text(rows[0]?.order_number),
    });
  } catch (cause) {
    throw error(cause.message || "The complete order could not be verified.", 409);
  }
  let result;
  try {
    result = await rpc("erp_order_authorized_delete_v1", {
      p_number: request.p_order_number, p_ids: request.p_ids, p_expected: request.p_expected,
      p_actor: actorId, p_actor_name: actorName.slice(0,160), p_permission: permission,
      p_atomic: atomic,
    }, { timeoutMs: 30000, attempts: 1, profileName: "orders.authorized-delete" });
  } catch (cause) {
    const code = cause?.details?.code;
    if (code === "42501") throw error("Delete permission or order scope is not allowed.", 403);
    if (code === "P0001") throw error("The order changed. Refresh it before repeating the deletion.", 409);
    throw error("Order could not be deleted. Verify the authorized-delete SQL migration or refresh the order.", 503);
  }
  if (result?.ok !== true || result?.affected !== request.p_ids.length)
    throw error("Deletion could not be fully verified. Refresh the orders list.", 409);
  return result;
}
