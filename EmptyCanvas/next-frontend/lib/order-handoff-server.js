import "server-only";
import { rpc } from "./supabase-rest";
import { getDirectAccountGate } from "./products-auth";

export const HANDOFF_PAGES = Object.freeze({ accounts: "Accounts Orders", warehouse: "Warehouse Orders" });

function error(message, status) {
  const e = new Error(message);
  e.status = status;
  throw e;
}
function memberId(gate) {
  const id = String(gate.memberId || gate.account?.teamMemberId || gate.account?.userSupabaseId || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) error("Verified member identity is unavailable.", 503);
  return id;
}

export async function handoffGate(mode) {
  if (!Object.hasOwn(HANDOFF_PAGES, mode)) error("Invalid workspace.", 400);
  const gate = await getDirectAccountGate([HANDOFF_PAGES[mode]]);
  if (!gate.ok) error(gate.error || "Authentication required.", gate.status || 503);
  return { account: gate.account, actor: memberId(gate) };
}

export async function loadHandoffOrders(actor, mode, { tab = "all", query = "", cursor = null } = {}) {
  const tabs = mode === "accounts" ? ["all", "pending_accounts", "approved"] : ["all", "preparing", "ready", "collected"];
  if (!tabs.includes(tab) || String(query).length > 120 || (cursor !== null && !/^[1-9]\d{0,9}$/.test(String(cursor)))) error("Invalid order filter.", 400);
  const payload = await rpc("erp_order_handoff_list_v1", {
    p_member: actor, p_mode: mode, p_tab: tab, p_query: String(query), p_cursor: cursor === null ? null : Number(cursor),
  }, { profileName: "orders.handoff.list" });
  if (!Array.isArray(payload?.orders)) error("The order handoff schema is unavailable.", 503);
  return payload;
}

export async function decideHandoffOrder(actor, mode, number, revision) {
  if (!/^[1-9]\d{0,9}$/.test(String(number)) || !/^[a-f0-9]{32}$/.test(String(revision))) error("Invalid order or revision.", 400);
  const result = await rpc("erp_order_handoff_decide_v1", {
    p_member: actor, p_mode: mode, p_number: String(number), p_revision: revision,
  }, { profileName: "orders.handoff.decide" });
  if (result?.ok !== true) error(result?.error || "Unable to update order handoff.", 409);
  return result;
}

// Enrich only order numbers already authorized by an existing Operations
// loader. The service-only RPC returns states, not other order data.
export async function attachHandoffStates(items) {
  if (!Array.isArray(items) || !items.length) return items;
  const relevant = item => ["requestproducts", "withdrawproducts"].includes(String(item?.orderType || "").toLowerCase().replace(/[^a-z]/g, ""));
  const numbers = [...new Set(items.filter(relevant).map(item => String(item.orderIdNumber || "")).filter(n => /^[1-9]\d{0,9}$/.test(n)))];
  if (!numbers.length) return items;
  const states = {};
  try {
    for (let i = 0; i < numbers.length; i += 500) {
      const result = await rpc("erp_order_handoff_status_v1", { p_numbers: numbers.slice(i, i + 500) }, { profileName: "orders.handoff.states" });
      if (result && typeof result === "object" && !Array.isArray(result)) Object.assign(states, result);
    }
  } catch {
    // Fail closed in the UI. Existing shipping/delivered orders and
    // maintenance continue to use their former controls.
  }
  return items.map(item => relevant(item) ? { ...item, handoffState: states[String(item.orderIdNumber)] || "unavailable" } : item);
}
