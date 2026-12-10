import "server-only";
import { handoffGate } from "./order-handoff-server";
import { PROCUREMENT_TABS } from "./procurement-status.mjs";
import { getDirectAccountGate } from "./products-auth";
import { rpc } from "./supabase-rest";
import { safeHandoffComponentUrl } from "./handoff-order-component-metadata.mjs";

export const PROCUREMENT_TITLE = "Procurement Orders";
export const PROCUREMENT_PATH = "/next/procurement-orders";
const validNumber = value => /^[1-9]\d{0,9}$/.test(String(value));
function failure(message, status) {
  return Object.assign(new Error(message), { status });
}
export async function procurementGate() {
  const gate = await getDirectAccountGate([PROCUREMENT_TITLE]);
  if (!gate.ok) throw failure(gate.error || "Procurement Orders access required.", gate.status || 503);
  const actor = String(gate.memberId || gate.account?.teamMemberId || gate.account?.userSupabaseId || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(actor)) throw failure("Verified member identity is unavailable.", 503);
  return { account: gate.account, actor };
}
const validId = value => /^[1-9]\d{0,17}$/.test(String(value));
const allowedTabs = new Set(PROCUREMENT_TABS.map(tab=>tab.key));
export async function procurementWorkspaceGate(warehouse) {
  return warehouse ? handoffGate("warehouse", "mark_ready") : procurementGate();
}

export async function procurementOrders(actor, { number = null, cursor = null, tab, warehouse = false, referralId = null } = {}) {
  const activeFilter = tab || (warehouse ? "purchased" : number ? "any" : "not_started");
  if ((number !== null && !validNumber(number)) ||
      (cursor !== null && !validId(cursor)) || (referralId !== null && !validId(referralId)) ||
      (warehouse ? activeFilter !== "purchased" : !allowedTabs.has(activeFilter) && !(number && activeFilter === "any"))) {
    throw failure("Invalid order filter.", 400);
  }
  const orders = [];
  let before = cursor, data;
  // Not-started referrals resolved through ordinary Warehouse preparation
  // don't appear as purchased or delivered. Skip sparse candidate pages.
  for (let page=0; page<3; page++) {
    data = await rpc("erp_procurement_orders_v3", { p_member: actor, p_mode: warehouse ? "warehouse" : "procurement",
      p_tab: activeFilter, p_number: number, p_before: before, p_id:referralId }, { profileName: "orders.procurement.status-list" });
    if (!Array.isArray(data?.orders) || (data.cursor && (!validId(data.cursor) ||
        (before && BigInt(data.cursor) >= BigInt(before))))) throw failure("Procurement Orders is unavailable.", 503);
    orders.push(...data.orders);
    if (orders.length || !data.cursor) break;
    before = data.cursor;
  }
  const activeTab = activeFilter === "any" ? orders[0]?.state || "not_started" : activeFilter;
  return {
    tab: activeTab, cursor: data.cursor || null, canPurchase: data.canPurchase === true, canReceive: data.canReceive === true,
    orders: orders.filter(order=>order.state===activeTab).map(
      ({ referralId, orderNumber, state, revision, sentAt, purchasedAt, receivedAt, delivery, priority, requesterName, items }) => ({
      referralId, orderNumber, state, revision, sentAt, purchasedAt, receivedAt, delivery, priority, requesterName,
      items: items.map(({ id, name, code, url, qty }) => ({ id, name, code, url: safeHandoffComponentUrl(url), qty })),
    })),
  };
}

export async function transitionProcurementOrder(actor, body) {
  const { referralId, revision, action, verified, quantities } = body || {};
  if (!validId(referralId) || !/^[a-f0-9]{32}$/.test(String(revision)) ||
      !["purchase","receive"].includes(action) || verified !== true) throw failure("Review every quantity and confirm the status change.", 400);
  if (action === "purchase" && (!quantities || typeof quantities !== "object" || Array.isArray(quantities) ||
      !Object.keys(quantities).length || Object.keys(quantities).length > 500 ||
      Object.entries(quantities).some(([id,qty])=>!/^[a-f0-9]{32}$/.test(id) ||
        typeof qty !== "number" || !Number.isFinite(qty) || qty <= 0 || qty > 1e9))) {
    throw failure("Select the purchased components and valid quantities.", 400);
  }
  const result = await rpc("erp_procurement_component_transition_v1", {
    p_member: actor, p_id: referralId, p_action: action, p_revision: revision, p_quantities:action === "purchase" ? quantities : null,
  }, { profileName: "orders.procurement.transition" });
  if (result?.ok !== true || result.state !== (action === "purchase" ? "purchased" : "delivered")) {
    throw failure(result?.error || "Could not update order status.", 409);
  }
  return { state: result.state, hasRemaining: result.hasRemaining === true };
}

export async function procurementReferralStatus(actor, number) {
  try {
    const status = await rpc("erp_procurement_referral_status_v1", {
      p_member: actor, p_number: String(number),
    }, { profileName: "orders.procurement.referral", timeoutMs: 3000 });
    return { available: true, sentAt: typeof status?.sentAt === "string" ? status.sentAt : null };
  } catch {
    // Do not break Warehouse details if Procurement has not been installed.
    return { available: false, sentAt: null };
  }
}
export async function sendProcurementShortages(actor, { orderNumber, revision, verified } = {}) {
  if (!validNumber(orderNumber) || !/^[a-f0-9]{32}$/.test(String(revision)) || verified !== true) {
    throw failure("Review the missing quantities and confirm sending.", 400);
  }
  try {
    const result = await rpc("erp_procurement_send_shortages_v1", {
      p_member: actor, p_number: String(orderNumber), p_revision: revision,
    }, { profileName: "orders.procurement.send" });
    if (!result?.ok || typeof result.sentAt !== "string") throw failure(result?.error || "Could not send shortages.", 409);
    return { sentAt: result.sentAt, alreadySent: result.alreadySent === true, referralId: result.referralId };
  } catch (error) {
    if (error?.details?.code === "42501") throw failure("Warehouse edit access required.", 403);
    if (error?.details?.code === "23514") throw failure("Enable Procurement Orders access for at least one active team member before sending.", 409);
    throw error;
  }
}

export async function procurementDetail(actor, { referralId, view, tab, revision }) {
  if (!validId(referralId) || !["pricing", "history"].includes(view)) throw failure("Invalid referral.", 400);
  if (view === "history") {
    const data = await rpc("erp_procurement_history_v1", { p_member: actor, p_id: referralId },
      { profileName: "orders.procurement.history" });
    if (!Array.isArray(data?.events)) throw failure("Referral not found.", 404);
    return { events: data.events };
  }
  if (!allowedTabs.has(tab) || !/^[a-f0-9]{32}$/.test(String(revision))) throw failure("Invalid referral view.", 400);
  const data = await rpc("erp_procurement_prices_v1", { p_member: actor, p_id: referralId, p_tab: tab, p_revision: revision },
    { profileName: "orders.procurement.pricing" });
  if (!data?.prices) throw failure("Quantities have changed. Reopen the order to see current prices.", 409);
  return { prices: data.prices };
}
