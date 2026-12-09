import * as destinations from "../lib/expense-destinations.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expenseOrderReferenceIds, verifiedExpenseOrderLabel, verifiedExpenseOrderGroups } from "../lib/expense-order-access.mjs";
import { orderScopeFor, ownerInOrderScope } from "../lib/order-data-scope.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const source = read("lib/expense-order-access.js").replace(/^import .*;$/gm, "").replace(/^export /gm, "");
const storage = read("lib/expenses-data.js");
const createSource = storage.slice(storage.indexOf("export async function createExpenseCashOut("),
  storage.indexOf("export async function settleExpenseAccount(")).replace("export async function", "async function");
const component = (id, number, approval = "Approved", owner = "member-a") =>
  ({ id, order_number: number, sv_approval: approval, team_member_id: owner });
const fixtureRows = [
  component("143-a", 143), component("143-b", 143, "Rejected"),
  component("144-a", 144), component("144-split", 144),
  component("149-a", 149),
];
const selection = { orderKeys: ["ord:144", "ord:143"], orderIds: ["144-a", "143-a"] };
const scoped = { featureAccess: { mode: "enforced", grants: {
  "orders.my.__scoped": { allowed: true },
  "orders.my.view": { allowed: true, scope: "own" },
} } };
function harness({ rows = fixtureRows, anchors = rows, cap = 1000, readPage } = {}) {
  const queries = [], inserted = [], uploads = [];
  const verify = vm.runInNewContext(source + "\nassertExpenseOrderReferences", {
    expenseOrderReferenceIds, verifiedExpenseOrderLabel, verifiedExpenseOrderGroups,
    orderScopeFor, process: { env: {} },
    resolveOrderScope: async () => "own",
    visibleOrderRow: row => ownerInOrderScope(row, "own", ["member-a"]),
    loadRawOrderRowsByIds: async ids => anchors.filter(row => ids.includes(row.id)),
    select: async (_table, params) => {
      queries.push(params);
      const numbers = params.order_number.slice(4, -1).split(",");
      const matching = rows.filter(row => numbers.includes(String(row.order_number)))
        .sort((a, b) => a.id.localeCompare(b.id));
      const offset = Number(params.offset || 0);
      if (readPage) return readPage(matching, offset);
      return matching.slice(offset, offset + Math.min(cap, Number(params.limit)));
    },
  });
  const create = vm.runInNewContext(createSource + "\ncreateExpenseCashOut", {
    ...destinations,
    text: value => String(value ?? "").trim(),
    expenseError: (message, status) => Object.assign(new Error(message), { status }),
    resolveExpenseMember: async () => ({ id: "member-a" }),
    expenseFundsTypeKey: value => value.toLowerCase(),
    assertExpenseOrderReferences: verify,
    buildExpenseScreenshotText: async payload => { uploads.push(payload); return "receipt"; },
    expenseBaseRowForMember: (_member, extra) => extra,
    expensesTable: () => "expenses",
    insert: async (_table, row) => { inserted.push(row); return row; },
    invalidateExpenseDataCaches: () => {},
    serializeExpense: row => row,
  });
  return { verify, create, queries, inserted, uploads };
}

test("approved picker anchors expand to complete current groups, including rejected and newly split rows", async () => {
  const { verify } = harness();
  const result = await verify(scoped, selection);
  assert.equal(result.orderLabel, "ORD-144, ORD-143");
  assert.deepEqual(Array.from(result.orderIds), ["143-a", "143-b", "144-a", "144-split"]);
});
test("actual Cash Out save stores verified IDs, one expense and the manual destination", async () => {
  const { create, inserted, uploads } = harness();
  const result = await create(scoped, {
    ...selection, fundsType: "Indrive", date: "2026-12-03", amount: 1200,
    destinationUserId: "__expense_other_destination__", destinationManualName: "Alexandria",
    screenshotDataUrl: "data:image/png;base64,abc", from: "Cairo", to: "Alexandria",
  });
  assert.equal(result.success, true);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].orders_raw, "143-a,143-b,144-a,144-split");
  assert.equal(inserted[0].orders_names, "ORD-144, ORD-143");
  assert.equal(inserted[0].destination_user_name, "Alexandria");
  assert.equal(inserted[0].cash_out, 1200);
  assert.equal(uploads.length, 1);
});
test("short PostgREST pages do not hide linked components", async () => {
  const { verify, queries } = harness({ cap: 2 });
  const result = await verify(scoped, selection);
  assert.equal(result.orderIds.length, 4);
  assert.deepEqual(queries.map(q => q.offset), ["0", "2", "4"]);
  assert.ok(queries.every(q => q.order === "id.asc"));
});
test("a hidden non-picker component rejects the whole order before a receipt upload or insert", async () => {
  const { create, inserted, uploads } = harness({
    rows: [...fixtureRows, component("143-private", 143, "Rejected", "member-b")],
  });
  await assert.rejects(() => create(scoped, {
    ...selection, fundsType: "Indrive", date: "2026-12-03", amount: 1200,
    destinationUserId: "__expense_other_destination__", destinationManualName: "Alexandria",
    screenshotDataUrl: "data:image/png;base64,abc",
  }), { status: 403 });
  assert.equal(inserted.length, 0);
  assert.equal(uploads.length, 0);
});
test("invalid keys, non-existing anchors and changed groups remain rejected", async () => {
  const { verify } = harness();
  await assert.rejects(() => verify(scoped, { ...selection, orderKeys: ["ord:143", "ord:149"] }), { status: 400 });
  await assert.rejects(() => verify(scoped, { ...selection, orderIds: ["143-a", "missing"] }), { status: 404 });
  const changed = harness({ rows: fixtureRows.filter(row => row.id !== "144-a"), anchors: fixtureRows });
  await assert.rejects(() => changed.verify(scoped, selection), { status: 409 });
  const moved = harness({ rows: fixtureRows.map(row => row.id === "144-a" ? { ...row, order_number: 143 } : row), anchors: fixtureRows });
  await assert.rejects(() => moved.verify(scoped, selection), { status: 409 });
});
test("verification refuses duplicate rows, missing groups and groups exceeding the reference limit", async () => {
  const duplicate = harness({ readPage: (rows, offset) => offset === 0 ? [rows[0]] : [rows[0]] });
  await assert.rejects(() => duplicate.verify({}, selection), { status: 503 });
  const missing = harness({ rows: fixtureRows.filter(row => row.order_number === 143), anchors: fixtureRows });
  await assert.rejects(() => missing.verify({}, selection), { status: 409 });
  const large = harness({ rows: Array.from({ length: 201 }, (_, i) => component("x" + i, 143)), cap: 70 });
  await assert.rejects(() => large.verify({}, { orderIds: ["x0"], orderKeys: ["ord:143"] }), { status: 400 });
});
test("legacy one-order links and manual expenses are retained", async () => {
  const { verify } = harness();
  assert.equal(await verify({}, {}), null);
  const old = await verify({}, { orderId: "ord:143", orderIds: ["143-a", "143-b"] });
  assert.equal(old.orderLabel, "ORD-143");
  assert.deepEqual(Array.from(old.orderIds), ["143-a", "143-b"]);
});
