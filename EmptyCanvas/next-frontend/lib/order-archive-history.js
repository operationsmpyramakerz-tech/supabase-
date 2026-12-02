import "server-only";
import { rpc } from "./supabase-rest";
import { buildAtomicOrderActionRequest } from "./order-atomic-policy.mjs";

const text = value => String(value ?? "").trim();
const error = (message, status) => Object.assign(new Error(message), { status });

// Only call after existing page/action/row scope checks. The SQL rechecks
// the authorized snapshot and records the event in the SAME transaction.
export async function archiveWithHistory({ account, rows, action, nextStatus, whole = false, atomic = false }) {
  const actorId = text(account?.teamMemberId || account?.userSupabaseId || account?.id);
  const actor = text(account?.name || account?.username);
  if (!actorId || !actor) throw error("Verified history actor is unavailable. Sign in again.", 503);
  const items = rows.map(row => ({
    id: text(row.id), number: text(row.order_number),
    owner: row.team_member_id ?? null, ownerName: row.team_member_name ?? null,
    status: row.status ?? null, approval: row.sv_approval ?? null,
    next: typeof nextStatus === "function" ? nextStatus(row) : nextStatus,
  }));
  const atomicRequest = atomic ? buildAtomicOrderActionRequest({
    action, ids: items.map(item => item.id), rows, orderNumber: items[0]?.number,
  }).p_expected : null;
  let result;
  try {
    result = await rpc("erp_order_history_archive_v2", {
      p_rows: items, p_action: action, p_actor_id: actorId, p_actor_name: actor.slice(0,160),
      p_whole: whole, p_atomic_expected: atomicRequest,
    }, { timeoutMs: 30000, attempts: 1, profileName: "orders.archive-with-history" });
  } catch (cause) {
    throw error(cause?.details?.code === "P0001"
      ? "Order changed. Refresh the order before repeating the action."
      : "Archive history could not be saved. Verify the Order History V4 SQL migration and refresh.", cause?.details?.code === "P0001" ? 409 : 503);
  }
  if (result?.ok !== true || result?.affected !== items.length) throw error("Archive result could not be verified. Refresh the order.", 409);
  return result;
}
