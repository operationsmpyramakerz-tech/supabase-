import "server-only";
import { assertOrderRecordVisible, visibleOrderRecords } from "./order-page-member-server";
import { rpc } from "./supabase-rest";
import { getDirectAccountGate } from "./products-auth";
import { featureAllowed } from "./feature-permissions-registry";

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

export async function handoffGate(mode, action = "view") {
  if (!Object.hasOwn(HANDOFF_PAGES, mode)) error("Invalid workspace.", 400);
  const gate = await getDirectAccountGate([HANDOFF_PAGES[mode]]);
  if (!gate.ok) error(gate.error || "Authentication required.", gate.status || 503);
  const permissions = mode === "accounts" ? accountsOrderPermissions(gate.account) : warehouseOrderPermissions(gate.account);
  if (!permissions.view || permissions[action] !== true) error(`${HANDOFF_PAGES[mode]} permission required.`, 403);
  return { account: gate.account, actor: memberId(gate) };
}

export async function loadHandoffOrders(actor, mode, { tab = "all", query = "", cursor = null } = {}) {
  const tabs = mode === "accounts" ? ["all", "pending_accounts", "approved"] : ["all", "preparing", "ready", "collected", "withdrawal_receiving", "withdrawal_received"];
  if (!tabs.includes(tab) || String(query).length > 120 || (cursor !== null && !/^[1-9]\d{0,9}$/.test(String(cursor)))) error("Invalid order filter.", 400);
  const payload = await rpc("erp_order_handoff_list_v1", {
    p_member: actor, p_mode: mode, p_tab: tab, p_query: String(query), p_cursor: cursor === null ? null : Number(cursor),
  }, { profileName: "orders.handoff.list" });
  if (!Array.isArray(payload?.orders)) error("The order handoff schema is unavailable.", 503);
  return payload;
}

// Browse lists with a separate cursor contract. Keep the old list RPC for
// the exact-read compatibility fallback and for rolling deployments only.
async function loadHandoffListPage(actor, mode, { tab = "all", query = "", cursor = null } = {}) {
  const tabs = mode === "accounts" ? ["all", "pending_accounts", "approved"] : ["all", "preparing", "ready", "collected", "withdrawal_receiving", "withdrawal_received"];
  if (!tabs.includes(tab) || String(query).length > 120 || (cursor !== null && !/^[1-9]\d{0,9}$/.test(String(cursor)))) error("Invalid order filter.", 400);
  try {
    const payload = await rpc("erp_order_handoff_page_v2", {
      p_member: actor, p_mode: mode, p_tab: tab, p_query: String(query), p_cursor: cursor === null ? null : Number(cursor),
    }, { profileName: "orders.handoff.list-page" });
    if (!Array.isArray(payload?.orders)) error("The order handoff schema is unavailable.", 503);
    if (payload.nextCursor != null && (!/^[1-9]\d{0,9}$/.test(String(payload.nextCursor)) ||
        (cursor !== null && Number(payload.nextCursor) >= Number(cursor)))) error("Invalid order page cursor.", 503);
    return payload;
  } catch (failure) {
    // During a rolling deploy only, the previous RPC remains usable.
    if (failure?.status !== 404 || failure?.details?.code !== "PGRST202") throw failure;
    return loadHandoffOrders(actor, mode, { tab, query, cursor });
  }
}

// A detail lookup must not project every earlier eligible order just to find
// one number. Keep the existing list/search RPC untouched. Only fall back for
// a missing migration, never a denied or otherwise failed authorization.
export async function loadExactHandoffOrder(actor, mode, number) {
  const exact = String(number ?? "");
  if (!Object.hasOwn(HANDOFF_PAGES, mode) || !/^[1-9]\d{0,9}$/.test(exact)) error("Invalid order or workspace.", 400);
  await assertOrderRecordVisible(actor,"orders."+mode,{number:exact});
  try {
    const payload = await rpc("erp_order_handoff_exact_v1", {
      p_member: actor, p_mode: mode, p_number: exact,
    }, { profileName: "orders.handoff.exact" });
    if (!Array.isArray(payload?.orders) || payload.orders.length > 1 ||
        payload.orders.some(order => String(order?.orderNumber) !== exact)) {
      error("The exact order handoff schema is unavailable.", 503);
    }
    return payload;
  } catch (failure) {
    // PostgREST returns PGRST202 only when this function is absent from the
    // schema cache (e.g. code deployed before the SQL migration).
    if (failure?.status !== 404 || failure?.details?.code !== "PGRST202") throw failure;
    const cursor = Number(exact) < 9999999999 ? String(Number(exact) + 1) : null;
    return loadHandoffOrders(actor, mode, { tab: "all", query: `ORD-${exact}`, cursor });
  }
}

export async function loadAccountsOrderSignaturePreview(actor, number) {
  const exact = await loadExactHandoffOrder(actor, "accounts", number);
  const order = exact.orders[0];
  if (order?.state !== "pending_accounts" || exact.canAct !== true) error("This order is no longer waiting for Accounts approval.", 409);
  const data = await rpc("erp_signature_current_v1", { p_member_id: actor, p_include_image: true });
  if (data?.version === null) return { orderNumber: number, revision: order.revision, signature: null };
  if (!data || !accountsSignatureVersion(data.version) || typeof data.png !== "string" ||
      data.png.length < 100 || data.png.length > 300000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.png)) {
    error("Your saved signature could not be loaded.", 503);
  }
  return { orderNumber: number, revision: order.revision, signature: { version: data.version, png: data.png } };
}

function accountsSignatureVersion(value) {
  return typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

export async function decideHandoffOrder(actor, mode, number, revision, quantities, signature, confirmed, availabilityReview = false) {
  if (!/^[1-9]\d{0,9}$/.test(String(number)) || !/^[a-f0-9]{32}$/.test(String(revision))) error("Invalid order or revision.", 400);
  await assertOrderRecordVisible(actor,"orders."+mode,{number});
  let result;
  if (mode === "warehouse" && availabilityReview === true) {
    if (!quantities || typeof quantities !== "object" || Array.isArray(quantities) ||
        !Object.keys(quantities).length || Object.keys(quantities).length > 500 ||
        Object.entries(quantities).some(([id,qty])=>!/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
          typeof qty !== "number" || !Number.isFinite(qty) || qty < 0 || qty > 1e9)) error("Review every approved component, including zero available.",400);
    result = await rpc("erp_order_handoff_classify_v1", {
      p_member: actor, p_number: String(number), p_revision: revision, p_quantities: quantities,
    }, { profileName:"orders.handoff.classify" });
  } else if (mode === "warehouse") {
    if (!quantities || typeof quantities !== "object" || Array.isArray(quantities) ||
        !Object.keys(quantities).length || Object.keys(quantities).length > 500 ||
        Object.entries(quantities).some(([id, qty]) => !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
          typeof qty !== "number" || !Number.isFinite(qty) || qty <= 0 || qty > 1e9)) error("Select valid component quantities to prepare.", 400);
    result = await rpc("erp_order_handoff_prepare_with_procurement_v1", {
      p_member: actor, p_number: String(number), p_revision: revision, p_quantities: quantities,
    }, { profileName: "orders.handoff.prepare" });
  } else if (mode === "accounts") {
    if (confirmed !== true || !accountsSignatureVersion(signature)) error("Confirm Accounts approval with your saved signature.", 400);
    result = await rpc("erp_accounts_order_sign_v1", {
      p_member: actor, p_number: String(number), p_revision: revision, p_signature: signature, p_confirmed: true,
    }, { profileName: "orders.accounts.sign" });
  } else error("Invalid workspace.", 400);
  if (result?.ok !== true) error(result?.error || "Unable to update order handoff.", 409);
  return result;
}

// Enrich only order numbers already authorized by an existing order
// loader. The service-only RPC returns states, not other order data.
export async function attachHandoffStates(items, { timeoutMs, signal } = {}) {
  if (!Array.isArray(items) || !items.length) return items;
  const relevant = item => ["requestproducts", "withdrawproducts"].includes(String(item?.orderType || "").toLowerCase().replace(/[^a-z]/g, ""));
  const numbers = [...new Set(items.filter(relevant).map(item => String(item.orderIdNumber || "")).filter(n => /^[1-9]\d{0,9}$/.test(n)))];
  if (!numbers.length) return items;
  const states = {};
  try {
    for (let i = 0; i < numbers.length; i += 500) {
      const args = { p_numbers: numbers.slice(i, i + 500) };
      let result;
      try { result = await rpc("erp_order_handoff_pickup_v2", args, { profileName: "orders.handoff.pickup", timeoutMs, signal }); }
      catch (failure) {
        if (failure?.status !== 404 || failure?.details?.code !== "PGRST202") throw failure;
        result = await rpc("erp_order_handoff_status_v1", args, { profileName: "orders.handoff.states", timeoutMs, signal });
      }
      if (result && typeof result === "object" && !Array.isArray(result)) Object.assign(states, result);
    }
  } catch (failure) {
    if (signal?.aborted || failure?.code === "REQUEST_ABORTED" || failure?.name === "AbortError") throw failure;
    // Fail closed in the UI. Existing shipping/delivered orders and
    // maintenance continue to use their former controls.
  }
  return items.map(item => {
    if (!relevant(item)) return item;
    const state = states[String(item.orderIdNumber)];
    return { ...item, handoffState: typeof state === "string" ? state : state?.state || "unavailable",
      ...(state?.withdrawalReturn === true ? { withdrawalReturn: true, withdrawalCanClose: state.canClose === true,
        withdrawalRevision: state.revision,
        withdrawalWarehouseQty: Number(state.movementById?.[String(item.id)]?.warehouseReceivedQty || 0),
        withdrawalTransitQty: Number(state.movementById?.[String(item.id)]?.inTransitQty || 0) } : {}),
      ...(state?.managed === true ? { managedPreparation: true, handoffRevision: state.revision,
        warehouseReadyQty: Number(state.readyById?.[String(item.id)] || 0),
        completeBeforeDelivery: state.completeBeforeDelivery === true } : {}) };
  });
}

// Both handoff workspaces keep independent feature grants and the SQL Page
// Access/edit checks. New read capabilities are explicit opt-in.
export function accountsOrderPermissions(account) {
  return Object.fromEntries(["view", "view_details", "export", "history", "approve"]
    .map(action => [action, featureAllowed(account, `orders.accounts.${action}`)]));
}

export function warehouseOrderPermissions(account) {
  return Object.fromEntries(["view", "view_details", "export", "history", "mark_ready"]
    .map(action => [action, featureAllowed(account, `orders.warehouse.${action}`)]));
}

// Allowlist the fulfillment fields. SQL already strips unitPrice for Warehouse;
// keep that guarantee even if the upstream payload gains additional fields.
export function warehouseOrderProjection(order) {
  const { orderNumber, owner, type, state, created, delivery, reason, priority, revision,
    accountsBy, accountsAt, warehouseBy, warehouseAt, collectedAt, historicalDelivery, managedPreparation, preparationTabs, withdrawalReturn, canClose } = order;
  return { orderNumber, owner, type, state, created, delivery, reason, priority, revision,
    accountsBy, accountsAt, warehouseBy, warehouseAt, collectedAt, historicalDelivery, managedPreparation, preparationTabs, withdrawalReturn, canClose,
    ...(order.warehouseFirst === true ? {warehouseFirst:true} : {}),
    ...(order.availabilityReviewed === true ? { availabilityReviewed:true, availabilityBy:order.availabilityBy, availabilityAt:order.availabilityAt } : {}),
    items: Array.isArray(order.items) ? order.items.map(({ id, name, qty, url, requestedQty, preparedQty, collectedQty, readyQty, toPrepareQty, pickedQty, warehouseReceivedQty, inTransitQty, pickupQty, assessedReadyQty, assessedPurchaseQty }) => ({ id, name, qty, url, requestedQty, preparedQty, collectedQty, readyQty, toPrepareQty, pickedQty, warehouseReceivedQty, inTransitQty, pickupQty,
      ...(order.availabilityReviewed === true ? {assessedReadyQty, assessedPurchaseQty} : {}) })) : [] };
}

export async function loadHandoffWorkspace(account, actor, mode, options = {}) {
  if (!Object.hasOwn(HANDOFF_PAGES, mode)) error("Invalid workspace.", 400);
  const permissions = mode === "accounts" ? accountsOrderPermissions(account) : warehouseOrderPermissions(account);
  if (!permissions.view) error(`${HANDOFF_PAGES[mode]} permission required.`, 403);
  // A user who may see list cards but not details cannot search hidden reason
  // or component text. Filter only the visible card fields on paginated rows.
  const query = String(options.query || "").trim();
  if (query.length > 120) error("Invalid order filter.", 400);
  // Skip a bounded number of empty candidate windows, so a sparse status or
  // visible-card search does not show a premature Empty state. Keep the
  // continuation cursor even when the scan budget runs out.
  let cursor = options.cursor ?? null;
  let payload, orders;
  for (let page = 0; page < 3; page++) {
    payload = await loadHandoffListPage(actor, mode, {
      ...options, cursor, query: permissions.view_details ? query : "",
    });
    const allowed=payload.orders.length ? await visibleOrderRecords(actor,"orders."+mode,payload.orders.map(order=>order.orderNumber)) : null;
    const scoped = allowed ? payload.orders.filter(order=>allowed.numbers.has(String(order.orderNumber))) : payload.orders;
    const visibleOrders = mode === "warehouse" ? scoped.map(warehouseOrderProjection) : scoped;
    orders = permissions.view_details ? visibleOrders : visibleOrders
      .filter(order => !query || `ORD-${order.orderNumber} ${order.owner || ""}`.toLowerCase().includes(query.toLowerCase()))
      .map(({ orderNumber, owner, type, state }) => ({ orderNumber, owner, type, state }));
    if (orders.length || !payload.nextCursor || (cursor !== null && Number(payload.nextCursor) >= Number(cursor))) break;
    cursor = payload.nextCursor;
  }
  const permittedAction = mode === "accounts" ? permissions.approve : permissions.mark_ready;
  return { ...payload, orders, permissions, canAct: payload.canAct === true && permittedAction && permissions.view_details };
}
