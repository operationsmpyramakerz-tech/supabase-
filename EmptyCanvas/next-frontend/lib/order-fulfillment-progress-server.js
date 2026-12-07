import "server-only";
import { select } from "./supabase-rest";
import { attachHandoffStates } from "./order-handoff-server";
import { isProductFulfillment, isProposalFulfillment, productFulfillmentStage } from "./order-fulfillment-progress.mjs";

const text = value => String(value ?? "").trim();
const normal = value => text(value).toLowerCase().replace(/[^a-z0-9]/g, "");
const columns = [
  "id", "order_number", "team_member_id", "order_type", "source_proposal_id", "issue_description",
  "status", "sv_approval", "operations_approval", "rejected_reason", "quantity_edited_by_supervisor",
  "quantity_requested", "quantity_progress", "quantity_received_by_operations", "quantity_remaining",
].join(",");

// Call only AFTER the existing details loader has authorized every selected
// row. Read sibling status fields only for that single order and owner. Some
// tabs intentionally open a subset; the stage is the only value we return.
export async function attachProductOrderProgress(items, { enrichHandoff = false } = {}) {
  if (!Array.isArray(items) || !items.length) return items;
  const first = items[0];
  const number = text(first.orderIdNumber);
  const owner = text(first.createdById ?? first.teamMemberId);
  const type = normal(first.orderType);
  const wholeOrder = /^[1-9]\d{0,9}$/.test(number) && /^[A-Za-z0-9_-]{1,128}$/.test(owner)
    && isProductFulfillment(type) && items.length <= 500 && items.every(item =>
      text(item.orderIdNumber) === number && text(item.createdById ?? item.teamMemberId) === owner
      && normal(item.orderType) === type && !isProposalFulfillment(item));
  if (!wholeOrder) return enrichHandoff ? attachHandoffStates(items) : items;

  const [siblings, handoffItems] = await Promise.all([
    select(text(process.env.SUPABASE_ORDERS_TABLE) || "orders", {
      select: columns, order_number: `eq.${number}`, limit: "501",
    }, { profileName: "orders.details.fulfillment-progress", timeoutMs: 3500 }).catch(() => null),
    attachHandoffStates(enrichHandoff ? items : [first], enrichHandoff ? {} : { timeoutMs: 3500 }),
  ]);
  const enriched = enrichHandoff ? handoffItems : items;
  const ids = new Set(Array.isArray(siblings) ? siblings.map(row => text(row.id)) : []);
  const handoff = handoffItems[0]?.handoffState;
  if (!Array.isArray(siblings) || !siblings.length || siblings.length > 500 || ids.size !== siblings.length
    || items.some(item => !ids.has(text(item.id)))
    || siblings.some(row => text(row.order_number) !== number || text(row.team_member_id) !== owner
      || normal(row.order_type) !== type || isProposalFulfillment(row))) {
    // A mismatched identity must not receive an order-wide state. Keep the
    // pre-existing Operations handoff metadata (used by its action controls).
    return enriched;
  }

  const stage = productFulfillmentStage(siblings, handoff);
  return enriched.map(item => ({ ...item, orderProgressStage: stage }));
}
