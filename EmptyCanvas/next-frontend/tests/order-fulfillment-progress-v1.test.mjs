import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as policy from "../lib/order-fulfillment-progress.mjs";
import { warehouseTabOrder } from "../lib/warehouse-preparation-policy.mjs";
const { productFulfillmentStage: stage, orderDetailsProgressStage: progress } = policy;
const row = (status, props = {}) => ({ id: "11", order_number: 194, team_member_id: "owner-1", order_type: "Request Products",
  status, quantity_requested: 5, quantity_received_by_operations: 0, quantity_remaining: 5,
  sv_approval: "Approved", ...props });
const item = (id = "11", owner = "owner-1") => ({ id, orderIdNumber: 194, createdById: owner, orderType: "Request Products" });

test("Review alone is not sufficient; the ready queue is still before Operations receipt", () => {
  assert.equal(stage([row("Pending", { sv_approval: "Not Started" })], "review_pending"), 1);
  assert.equal(stage([row("In progress")], "pending_accounts"), 1);
  assert.equal(stage([row("In progress")], "preparing"), 2);
  assert.equal(stage([row("Prepared")], "ready"), 2);
  assert.equal(stage([row("Shipped", { quantity_received_by_operations: 5, quantity_remaining: 0 })], "collected"), 3);
  assert.equal(stage([row("Arrived", { quantity_received_by_operations: 5, quantity_remaining: 0 })], "collected"), 4);
});

test("partial receipt or delivery does not indicate final delivery, including negative withdrawal amounts", () => {
  const shipped = row("Shipped", { quantity_received_by_operations: -2, quantity_remaining: -3 });
  const delivered = row("Arrived", { quantity_received_by_operations: 5, quantity_remaining: 0 });
  assert.equal(stage([shipped, row("In progress", { id: "12" })], "preparing"), 3);
  assert.equal(stage([delivered, row("In progress", { id: "12" })], "ready"), 3);
  assert.equal(stage([row("Arrived", { quantity_received_by_operations: -2, quantity_remaining: -3 })], "collected"), 3);
  assert.equal(stage([row("Arrived", { quantity_requested: -5, quantity_received_by_operations: -5, quantity_remaining: null })], "collected"), 4);
  assert.equal(stage([row("Arrived", { quantity_received_by_operations: 2, quantity_remaining: null })], "collected"), 3);
  assert.equal(stage([delivered, row("Pending", { sv_approval: "Rejected" })], "collected"), 4);
  assert.equal(stage([row("Archive")], "not_applicable"), 1);
  assert.equal(stage([], "collected", { historicalDelivery: true }), 4);
  assert.equal(stage([shipped], "invalid"), 1);
});

test("authoritative stage is independent of a workspace filter; unknown full scope cannot light Delivered", () => {
  const order = { state: "ready", managedPreparation: true, orderProgressStage: 3,
    items: [{ id: "11", qty: 5, readyQty: 3, toPrepareQty: 2, collectedQty: 1 }] };
  for (const tab of ["preparing", "ready", "collected"])
    assert.equal(warehouseTabOrder(order, tab).orderProgressStage, 3);
  const group = { orderType: "Withdraw Products", items: [{ ...row("Delivered", { quantity_remaining: 0 }), orderProgressStage: 3 }] };
  assert.equal(progress(group, 4), 3);
  assert.equal(progress({ ...group, items: [row("Delivered", { quantity_remaining: 0 })] }, 4), 3);
  assert.equal(progress({ ...group, orderType: "Request Maintenance" }, 4), 4);
  assert.equal(progress({ ...group, items: [{ sourceProposalId: "5" }] }, 2), 2);
});

const source = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
function mockSnapshot(siblings, options = {}) {
  const calls = [];
  const js = source("lib/order-fulfillment-progress-server.js").replace(/^import .*;$/gm, "").replace("export async function", "async function");
  const load = new Function("select", "attachHandoffStates", ...Object.keys(policy), js + "\nreturn attachProductOrderProgress;")(
    async (_table, query) => { calls.push(query); if (options.error) throw Error("unavailable"); return siblings; },
    async items => items.map(it => ({ ...it, handoffState: options.state || "ready", warehouseReadyQty: 5 })),
    ...Object.values(policy),
  );
  return { load, calls };
}
test("sibling aggregation returns one stage, does not expose sibling rows, and still preserves Operations action state", async () => {
  const h = mockSnapshot([row("Arrived", { quantity_remaining: 0 }), row("In progress", { id: "12" })]);
  assert.deepEqual(await h.load([item()]), [{ ...item(), orderProgressStage: 3 }]);
  assert.equal(h.calls[0].order_number, "eq.194");
  assert.equal(h.calls[0].limit, "501");
  assert.doesNotMatch(h.calls[0].select, /product_name|unit_price/);
  const [ops] = await h.load([item()], { enrichHandoff: true });
  assert.equal(ops.warehouseReadyQty, 5);
  assert.equal(ops.orderProgressStage, 3);
});

test("mixed owner, wrong identity, missing IDs, duplicate, missing order, proposal or unavailable data do not return an aggregate", async () => {
  for (const [rows,opts] of [
    [[row("Shipped", { team_member_id: "other" })], {}],
    [[row("Shipped", { order_number: 195 })], {}],
    [[row("Shipped", { order_type: "Withdraw Products" })], {}],
    [[row("Shipped", { id: "99" })], {}],
    [[row("Shipped"), row("In progress")], {}],
    [[], {}],
    [[row("Shipped", { source_proposal_id: "100" })], {}],
    [[row("Shipped")], { error: true }],
  ]) {
    const h = mockSnapshot(rows,opts);
    assert.deepEqual(await h.load([item()]), [item()]);
  }
  const h = mockSnapshot([row("Shipped")]);
  assert.deepEqual(await h.load([item(),item("12","another-owner")]), [item(),item("12","another-owner")]);
  assert.equal(h.calls.length, 0);
});

test("all five workspaces use the shared track using the authorized detail state", () => {
  for (const f of ["CurrentOrdersHeavyModals", "OrdersReviewHeavyModals", "OperationsOrdersHeavyModals"])
    assert.match(source("components/orders/"+f+".jsx"), /<OrderProgressTrack stage=\{orderDetailsProgressStage\(group,/);
  assert.match(source("components/orders/HandoffOrderDetail.jsx"), /<OrderProgressTrack stage=\{order.orderProgressStage\}/);
  for (const f of ["accounts", "warehouse"])
    assert.match(source("lib/"+f+"-order-details-server.js"), /orderProgressStage: productFulfillmentStage\(rows, order.state, order\)/);
  for (const route of ["orders/current", "orders/requested", "sv-orders"])
    assert.match(source("app/api/"+route+"/details-direct/route.js"), /await attachProductOrderProgress\(items/);
  const track = source("components/orders/OrderProgressTrack.jsx");
  assert.match(track,/loading \? 0/);
  assert.match(track,/step === current \? "is-current"/);
  assert.deepEqual(policy.ORDER_PROGRESS_STEPS.map(x => x.icon), ["eye","activity","truck","home"]);
});
