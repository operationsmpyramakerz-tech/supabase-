import "server-only";
import { PROCUREMENT_TABS } from "./procurement-status.mjs";
import { featureAllowed } from "./feature-permissions-registry";
import { procurementPermissions, procurementOrderForViewer } from "./procurement-permissions.mjs";
import { getDirectAccountGate } from "./products-auth";
import { assertOrderRecordVisible, visibleOrderRecords } from "./order-page-member-server";
import { rpc } from "./supabase-rest";
import { safeHandoffComponentUrl } from "./handoff-order-component-metadata.mjs";

export const PROCUREMENT_TITLE = "Procurement Orders";
export const PROCUREMENT_PATH = "/next/procurement-orders";
const validNumber = value => /^[1-9]\d{0,9}$/.test(String(value));
function failure(message, status) {
  return Object.assign(new Error(message), { status });
}
export async function procurementGate(action = "view") {
  const gate = await getDirectAccountGate([PROCUREMENT_TITLE]);
  if (!gate.ok) throw failure(gate.error || "Procurement Orders access required.", gate.status || 503);
  const actor = String(gate.memberId || gate.account?.teamMemberId || gate.account?.userSupabaseId || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(actor)) throw failure("Verified member identity is unavailable.", 503);
  const permissions = procurementPermissions(gate.account, featureAllowed);
  if (permissions.view !== true || !Object.hasOwn(permissions, action) || permissions[action] !== true) {
    throw failure("Procurement Orders permission required.", 403);
  }
  return { account: gate.account, actor, permissions };
}
const validId = value => /^[1-9]\d{0,17}$/.test(String(value));
const allowedTabs = new Set(PROCUREMENT_TABS.map(tab=>tab.key));

export async function procurementOrders({ actor, permissions }, { number = null, cursor = null, tab, referralId = null } = {}) {
  if (permissions?.view !== true) throw failure("Procurement Orders permission required.", 403);
  const activeFilter = tab || (number ? "any" : "not_started");
  if ((number !== null && !validNumber(number)) ||
      (cursor !== null && !validId(cursor)) || (referralId !== null && !validId(referralId)) ||
      (!allowedTabs.has(activeFilter) && !(number && activeFilter === "any"))) {
    throw failure("Invalid order filter.", 400);
  }
  const orders = [];
  let before = cursor, data;
  // Not-started referrals resolved through ordinary Warehouse preparation
  // don't appear as purchased or delivered. Skip sparse candidate pages.
  for (let page=0; page<3; page++) {
    data = await rpc("erp_procurement_orders_v3", { p_member: actor, p_mode: "procurement",
      p_tab: activeFilter, p_number: number, p_before: before, p_id:referralId }, { profileName: "orders.procurement.status-list" });
    if (!Array.isArray(data?.orders) || (data.cursor && (!validId(data.cursor) ||
        (before && BigInt(data.cursor) >= BigInt(before))))) throw failure("Procurement Orders is unavailable.", 503);
    const allowed=data.orders.length ? await visibleOrderRecords(actor,"orders.procurement",[],data.orders.map(order=>order.referralId)) : null;
    orders.push(...(allowed ? data.orders.filter(order=>allowed.referrals.has(String(order.referralId))) : data.orders));
    if (orders.length || !data.cursor) break;
    before = data.cursor;
  }
  const activeTab = activeFilter === "any" ? (orders[0]?.archived === true ? "archive" : orders[0]?.state || "not_started") : activeFilter;
  return {
    tab: activeTab, cursor: data.cursor || null, permissions,
    canPurchase: data.canPurchase === true && permissions.mark_purchased === true,
    orders: orders.filter(order => (order.archived === true ? "archive" : order.state) === activeTab)
      .map(order => procurementOrderForViewer(order, permissions, safeHandoffComponentUrl)),
  };
}

export async function transitionProcurementOrder(actor, body) {
  const { referralId, revision, action, verified, quantities } = body || {};
  if (!validId(referralId) || !/^[a-f0-9]{32}$/.test(String(revision)) ||
      action !== "purchase" || verified !== true) throw failure("Review every quantity and confirm the status change.", 400);
  if (!quantities || typeof quantities !== "object" || Array.isArray(quantities) ||
      !Object.keys(quantities).length || Object.keys(quantities).length > 500 ||
      Object.entries(quantities).some(([id,qty])=>!/^[a-f0-9]{32}$/.test(id) ||
        typeof qty !== "number" || !Number.isFinite(qty) || qty <= 0 || qty > 1e9)) {
    throw failure("Select the purchased components and valid quantities.", 400);
  }
  await assertOrderRecordVisible(actor,"orders.procurement",{referral:referralId});
  const result = await rpc("erp_procurement_component_transition_v1", {
    p_member: actor, p_id: referralId, p_action: "purchase", p_revision: revision, p_quantities:quantities,
  }, { profileName: "orders.procurement.transition" });
  if (result?.ok !== true || result.state !== "purchased") {
    throw failure(result?.error || "Could not update order status.", 409);
  }
  return { state: result.state, hasRemaining: result.hasRemaining === true };
}

const MANAGE_ACL = new Map([["edit","edit"],["delete","delete"],["archive","archive"],["restore","archive"]]);
export async function manageProcurementReferral(body) {
  const action = MANAGE_ACL.get(body?.action);
  if (!action || !validId(body?.referralId) || !/^[a-f0-9]{32}$/.test(String(body?.manageRevision))
    || body?.verified !== true) throw failure("Review and confirm this action first.", 400);
  const { actor } = await procurementGate(action);
  const quantities = body.action === "edit" ? body.quantities : null;
  if (body.action === "edit" && (!quantities || typeof quantities !== "object" || Array.isArray(quantities)
    || !Object.keys(quantities).length || Object.keys(quantities).length > 500
    || Object.entries(quantities).some(([id,qty])=>!/^[a-f0-9]{32}$/.test(id)
      || typeof qty !== "number" || !Number.isFinite(qty) || qty <= 0 || qty > 1e9))) {
    throw failure("Enter valid quantities within the shortage limits.", 400);
  }
  await assertOrderRecordVisible(actor,"orders.procurement",{referral:body.referralId});
  const result = await rpc("erp_procurement_manage_v1", {
    p_member: actor, p_id: body.referralId, p_action: body.action, p_revision: body.manageRevision,
    p_quantities: quantities,
  }, { profileName: "orders.procurement.manage" });
  if (result?.ok !== true || result?.action !== body.action) throw failure(result?.error || "Unable to update this referral.", 409);
  return { action: result.action };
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
  await assertOrderRecordVisible(actor,"orders.warehouse",{number:orderNumber});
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
  await assertOrderRecordVisible(actor,"orders.procurement",{referral:referralId});
  if (view === "history") {
    const data = await rpc("erp_procurement_history_v1", { p_member: actor, p_id: referralId },
      { profileName: "orders.procurement.history" });
    if (!Array.isArray(data?.events)) throw failure("Referral not found.", 404);
    return { events: data.events };
  }
  if (!allowedTabs.has(tab) || tab === "archive" || !/^[a-f0-9]{32}$/.test(String(revision))) throw failure("Invalid referral view.", 400);
  const data = await rpc("erp_procurement_prices_v1", { p_member: actor, p_id: referralId, p_tab: tab, p_revision: revision },
    { profileName: "orders.procurement.pricing" });
  if (!data?.prices) throw failure("Quantities have changed. Reopen the order to see current prices.", 409);
  return { prices: data.prices };
}
