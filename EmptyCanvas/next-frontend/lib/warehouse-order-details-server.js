import "server-only";
import { productFulfillmentStage } from "./order-fulfillment-progress.mjs";
import { rpc, select } from "./supabase-rest";
import { loadExactHandoffOrder, warehouseOrderProjection } from "./order-handoff-server";
import { validHistoryNumber } from "./order-history-policy.mjs";
import { enrichOrderDetailGrouping } from "./order-details-data";
import { enrichHandoffOrderItems, safeHandoffComponentUrl } from "./handoff-order-component-metadata.mjs";

const text = value => String(value ?? "").trim();
const normal = value => text(value).toLowerCase().replace(/[^a-z]/g, "");
function fail(message, status) { const error = new Error(message); error.status = status; throw error; }

// The exact service-only lookup preserves queue eligibility, including
// historically delivered orders. The server helper handles older schemas.
async function eligibleOrder(actor, number) {
  if (!validHistoryNumber(number)) fail("Invalid order number.", 400);
  const result = await loadExactHandoffOrder(actor, "warehouse", number);
  const order = result.orders.find(item => String(item.orderNumber) === String(number));
  if (!order || !["warehouse_review","preparing","ready","collected","withdrawal_receiving","withdrawal_received","withdrawal_closed"].includes(order.state)) fail("Order is not available in Warehouse Orders.", 404);
  return { ...warehouseOrderProjection(order), canAct: result.canAct === true };
}

const snapshotKey = order => JSON.stringify([String(order.orderNumber), order.revision, order.state, order.accountsAt, order.items]);
export async function assertWarehouseOrderFresh(actor, snapshot) {
  const fresh = await eligibleOrder(actor, snapshot.order.orderNumber);
  if (snapshotKey(fresh) !== snapshot.sourceKey) fail("Order changed. Refresh and try again.", 409);
}

export async function loadWarehouseOrderSnapshot(actor, number, { includeCatalogDetails = true, includeFinancialDetails = false } = {}) {
  const order = await eligibleOrder(actor, number);
  if (text(process.env.SUPABASE_ORDERS_TABLE || "orders") !== "orders") fail("Order data source is unavailable.", 503);
  const rows = await select("orders", {
    select: "*", order_number: `eq.${number}`, limit: "501",
  }, { profileName: "orders.warehouse.details", timeoutMs: 8000 });
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) fail("Unable to verify the complete order.", 409);
  const ids = new Map(rows.map(row => [text(row.id), row]));
  if (ids.size !== rows.length || !Array.isArray(order.items) || !order.items.length ||
      order.items.length > 500 || new Set(order.items.map(item => text(item.id))).size !== order.items.length ||
      order.items.some(item => !ids.has(text(item.id)))) fail("Order changed. Refresh and try again.", 409);
  const items = order.items.map(item => {
    const row = ids.get(text(item.id));
    return {
      ...item, url: safeHandoffComponentUrl(item.url) || safeHandoffComponentUrl(row.product_url),
      // The detail route has explicit view_details permission; use only the
      // verified order row's recorded price, not a catalog or browser value.
      ...(includeFinancialDetails ? { unitPrice: Number.isFinite(Number(row.unit_price)) ? Number(row.unit_price) : 0 } : {}),
      productName: item.name, productId: text(row.product_id), idCode: text(row.customize_id),
      productTag: text(row.product_tag), kitTag: text(row.kit_tag), kitFolderName: text(row.kit_folder_name),
    };
  });
  const components = includeCatalogDetails ? await enrichHandoffOrderItems(items, enrichOrderDetailGrouping) : items;
  const snapshot = { order: { ...order, items: components, orderProgressStage: productFulfillmentStage(rows, order.state, order) }, sourceKey: snapshotKey(order), rows };
  await assertWarehouseOrderFresh(actor, snapshot);
  return snapshot;
}

export async function loadWarehouseOrderHistory(actor, number) {
  const snapshot = await loadWarehouseOrderSnapshot(actor, number, { includeCatalogDetails: false });
  const owner = text(snapshot.rows[0]?.team_member_id);
  const type = normal(snapshot.order.type);
  // Every persisted row must belong to the same verified order identity. Do
  // not extend Warehouse access to arbitrary order numbers or proposal history.
  if (!owner || !["requestproducts","withdrawproducts"].includes(type) ||
      snapshot.rows.some(row => !text(row.id) || text(row.team_member_id) !== owner ||
        normal(row.order_type) !== type || text(row.source_proposal_id) ||
        /^created from proposal:/i.test(text(row.issue_description)))) fail("Order history identity could not be verified.", 403);
  const result = await rpc("erp_order_history_read_v1", {
    p_number: String(number), p_identity: snapshot.rows.map(row => ({ id: text(row.id), owner: text(row.team_member_id) })),
  }, { profileName: "orders.warehouse.history", timeoutMs: 10000 });
  if (result?.changed === true) fail("Order changed. Refresh and try again.", 409);
  if (!Array.isArray(result?.events)) fail("Order history is unavailable.", 503);
  await assertWarehouseOrderFresh(actor, snapshot);
  return { events: result.events.map(({ id, action, actor, at }) => ({ id, action, actor, at })),
    truncated: result.truncated === true };
}
