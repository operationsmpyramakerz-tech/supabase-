import "server-only";
import { rpc, select } from "./supabase-rest";
import { loadRawOrderRowsByIds } from "./order-details-data";
import { resolveOrderScope, visibleOrderRow } from "./order-data-scope";
import { getReviewerVisibility } from "./reviewer-visibility-service";
import { validHistoryNumber, OPERATIONS_HISTORY_ACTION, successfulHistoryAction } from "./order-history-policy.mjs";

const text = value => String(value ?? "").trim();
function failure(message, status) { const e = new Error(message); e.status = status; throw e; }

export async function loadOrderHistory(account, number, { audience = "operations" } = {}) {
  if (audience !== "operations" && audience !== "review" && audience !== "current") failure("Invalid history audience.", 400);
  if (!validHistoryNumber(number)) failure("Invalid order number.", 400);
  if (text(process.env.SUPABASE_ORDERS_TABLE || "orders") !== "orders") failure("Order history is unavailable for this data source.", 503);
  // Authorize EVERY row of the order, not only a client-supplied component id.
  const rows = await select("orders", {
    select: audience === "review" ? "id,order_number,team_member_id,issue_description" : "id,order_number,team_member_id", order_number: `eq.${number}`, limit: "501",
  }, { profileName: "orders.history.scope", timeoutMs: 8000 });
  if (!Array.isArray(rows) || rows.length > 500) failure("Unable to verify the complete order.", 409);
  if (!rows.length) failure("Order not found.", 404);
  if (audience === "review") {
    const visible = await getReviewerVisibility(account, { fresh: true });
    const ids = new Set((visible?.ids || []).map(text).filter(Boolean));
    // Audit reads require an assigned owner ID on EVERY row. A name alone
    // cannot bind the RPC identity to the authorized reviewer school.
    if (rows.some(row => !ids.has(text(row.team_member_id))
      || /^created from proposal:/i.test(text(row.issue_description)))) failure("Order history is outside your assigned reviewer schools.", 403);
  } else if (audience === "current") {
    const [viewScope, detailScope, historyScope] = await Promise.all([
      resolveOrderScope(account, "orders.my.view"),
      resolveOrderScope(account, "orders.my.view_details"),
      resolveOrderScope(account, "orders.my.history"),
    ]);
    const self = text(account?.teamMemberId || account?.userSupabaseId);
    // My Orders without the row-scope switch means OWN, not global access.
    // Audit history also requires a stored owner ID: a legacy name match is
    // not sufficient to bind ownership to the identity-guarded RPC.
    const allows = (row, scope) => Boolean(text(row.team_member_id))
      && (scope.scope === null
        ? Boolean(self) && text(row.team_member_id) === self
        : visibleOrderRow(row, scope));
    if (rows.some(row => !allows(row, viewScope) || !allows(row, detailScope)
      || !allows(row, historyScope))) failure("Order history is outside your permitted My Orders scope.", 403);
  } else {
    const [viewScope, detailScope, historyScope] = await Promise.all([
      resolveOrderScope(account, "orders.operations.view"),
      resolveOrderScope(account, "orders.operations.details"),
      resolveOrderScope(account, "orders.operations.history"),
    ]);
    if (rows.some(row => !visibleOrderRow(row, viewScope) || !visibleOrderRow(row, detailScope)
      || !visibleOrderRow(row, historyScope))) failure("Order history access denied.", 403);
  }
  const identity = rows.map(row => ({ id: text(row.id), owner: text(row.team_member_id) }));
  const result = await rpc("erp_order_history_read_v1", {
    p_number: String(number), p_identity: identity,
  }, { profileName: "orders.history.read", timeoutMs: 10000 });
  if (result?.changed === true) failure("Order changed. Refresh and try again.", 409);
  if (!Array.isArray(result?.events)) failure("Order history is unavailable.", 503);
  return result;
}

// Resolve from persisted component IDs after the mutation's existing auth check.
// Optional audit cannot turn a committed business operation into a failed one.
export async function captureOperationsHistoryTargets(action, ids) {
  if (action !== "approval" && !Object.hasOwn(OPERATIONS_HISTORY_ACTION, action)) return [];
  const clean = [...new Set((Array.isArray(ids) ? ids : [ids]).map(text).filter(Boolean))];
  if (!clean.length || clean.length > 500 || text(process.env.SUPABASE_ORDERS_TABLE || "orders") !== "orders") return [];
  try {
    const rows = await loadRawOrderRowsByIds(clean);
    if (!Array.isArray(rows) || rows.length !== clean.length) return [];
    const byNumber = new Map();
    for (const row of rows) {
      const number = text(row.order_number);
      if (!validHistoryNumber(number)) continue;
      const maintenance = text(row.order_type).toLowerCase().replace(/[^a-z]/g, "") === "requestmaintenance";
      if (!byNumber.has(number)) byNumber.set(number, maintenance);
      else byNumber.set(number, byNumber.get(number) && maintenance);
    }
    return [...byNumber].map(([number, maintenance]) => ({ number, maintenance }));
  } catch { return []; }
}
export async function recordOperationsHistory(account, targets, action, result) {
  if (result?.historyRecorded === true) return;
  const actorId = text(account?.teamMemberId || account?.userSupabaseId || account?.id);
  const actor = text(account?.name || account?.username);
  if (!targets.length || !actorId || !actor) return;
  const byEvent = new Map();
  for (const target of targets) {
    const event = successfulHistoryAction(action, result, target.maintenance);
    if (!event) continue;
    if (!byEvent.has(event)) byEvent.set(event, []);
    byEvent.get(event).push(target.number);
  }
  try {
    for (const [event, numbers] of byEvent) {
      await rpc("erp_order_history_record_v1", {
        p_numbers: numbers, p_action: event, p_actor_id: actorId, p_actor_name: actor.slice(0,160),
      }, { profileName: "orders.history.record", timeoutMs: 5000 });
    }
  } catch (error) {
    console.warn("[operations-orders] Committed action; order history recording unavailable:", error?.code || "history");
  }
}
