import "server-only";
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
export async function procurementOrders(actor, { number = null, cursor = null } = {}) {
  if ((number !== null && !validNumber(number)) ||
      (cursor !== null && !/^[1-9]\d{0,17}$/.test(String(cursor)))) throw failure("Invalid order filter.", 400);
  const data = await rpc("erp_procurement_orders_v1", {
    p_member: actor, p_number: number, p_before: cursor,
  }, { profileName: "orders.procurement.list" });
  if (!Array.isArray(data?.orders)) throw failure("Procurement Orders is unavailable.", 503);
  return {
    cursor: data.cursor || null,
    orders: data.orders.map(({ orderNumber, sentAt, delivery, priority, items }) => ({
      orderNumber, sentAt, delivery, priority,
      items: items.map(({ id, name, code, url, qty }) => ({ id, name, code, url: safeHandoffComponentUrl(url), qty })),
    })),
  };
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
