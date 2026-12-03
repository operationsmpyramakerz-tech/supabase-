import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { parseOrderRevisionLink, revisionEntryPath, storeRevisionEditTransfer } from "../lib/order-revision-link.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const service = read("lib/shopping-cart-order-service.js");
const api = read("app/api/orders/current/revision-edit-direct/route.js");
const client = read("components/orders/RevisionEditEntry.jsx");
const target = { order: "ORD-194", type: "request-products", revision: "12" };
const account = { teamMemberId: "55" };
const rows = [
  { id: "8", team_member_id: "55", order_number: 194, order_type: "Request Products", status: "Under Supervision" },
  { id: "9", team_member_id: "55", order_number: 194, order_type: "Request Products", status: "Under Supervision" },
  { id: "10", team_member_id: "55", order_number: 194, order_type: "Request Products", status: "Archived" },
];
const access = { returned: true, canEdit: true, requestId: "12", orderNumber: "194", revision: "baseline" };
const response = { ok: true, revisionEdit: true, count: 2, orderType: "Request Products", editToken: "signed-edit",
  products: [{ id: "1", orderRowId: "8", quantity: 2 }, { id: "2", orderRowId: "9", quantity: 1 }],
  reason: "Lab", priorityLevel: "Urgent", requestedDeliveryDate: "2026-12-12" };
const signed = { revisionRequestId: "12", orderNumber: 194, orderType: "Request Products", revisionBaseline: "baseline" };
const text = v => String(v ?? "").trim();
function harness({ selected = rows, grant = access, result = response, token = signed } = {}) {
  const calls = [];
  const ctx = { parseOrderRevisionLink, text, rawOrderType: row => row.order_type,
    accountMemberId: a => a.teamMemberId, isSupabaseConfigured: () => true,
    directError: (message, status) => Object.assign(new Error(message), { status }),
    select: async (table, params) => { calls.push(["select", table, params]); return selected; },
    orderTable: () => "orders",
    readOrderRevisionAccess: async (a, ids) => { calls.push(["access", a, ids]); return grant; },
    initializeCurrentOrderEditDirect: async ({ account, orderIds }) => { calls.push(["edit", account, orderIds]); return result; },
    verifySignedPayload: (value, scope, a) => { calls.push(["verify", value, scope, a]); return token; },
  };
  const start = service.indexOf("export async function initializeReturnedOrderRevisionDirect(");
  const end = service.indexOf("async function createNewOrderDirect(", start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(service.slice(start, end).replace(/^export /gm, ""), ctx);
  return { calls, open: (link = target) => ctx.initializeReturnedOrderRevisionDirect({ account, link }) };
}
test("exact link parser accepts only the three flows, positive order and cycle IDs", () => {
  for (const type of ["request-products", "withdraw-products", "request-maintenance"]) {
    assert.ok(parseOrderRevisionLink({ ...target, type }));
  }
  for (const bad of [{ order:"ORD-0" }, { order:["ORD-194"] }, { revision:"0" }, { revision:"1&extra=2" },
    { type:"constructor" }, { type:"../new" }, { revision:["12"] }]) {
    assert.equal(parseOrderRevisionLink({ ...target, ...bad }), null);
  }
  assert.equal(revisionEntryPath(parseOrderRevisionLink(target)), "/next/orders/revise?order=ORD-194&type=request-products&revision=12");
});
test("server opens exactly all unarchived owned rows and validates the signed cycle", async () => {
  const { open, calls } = harness();
  assert.equal(await open(), response);
  assert.equal(calls[0][2].order_number, "eq.194");
  assert.equal(calls[0][2].team_member_id, "eq.55");
  assert.deepEqual(Array.from(calls[1][2]), ["8", "9"]);
  assert.deepEqual(Array.from(calls[2][2]), ["8", "9"]);
  assert.equal(calls[3][2], "edit-order");
});
test("other users, wrong types, missing or stale revisions are blocked before initializing any edit", async () => {
  for (const options of [
    { selected: [] }, { selected: rows.map(row => ({ ...row, team_member_id:"56" })) },
    { selected: rows.map(row => ({ ...row, order_number:195 })) },
    { selected: rows.map(row => ({ ...row, order_type:"Withdraw Products" })) },
    { grant: { returned:false, canEdit:false } }, { grant:{...access,canEdit:false} },
    { grant:{...access,requestId:"13"} }, { grant:{...access,orderNumber:"195"} },
  ]) {
    const { open, calls } = harness(options);
    await assert.rejects(open(), {status:403});
    assert.ok(!calls.some(call => call[0] === "edit"));
  }
  const h = harness();
  await assert.rejects(h.open({...target,order:"ORD-194&anything"}), {status:400});
  assert.equal(h.calls.length,0);
});
test("race or partial draft cannot fall back to an ordinary edit or a new returned cycle", async () => {
  for (const options of [
    { result:{...response,revisionEdit:false} },
    { token:{...signed,revisionRequestId:"13"} },
    { token:{...signed,revisionBaseline:"changed"} },
    { token:{...signed,orderNumber:195} },
    { result:{...response,products:[response.products[0]]} },
    { result:{...response,products:[response.products[0],response.products[0]]} },
  ]) await assert.rejects(harness(options).open(), {status:403});
});
test("all three workflows retain the signed token and exact draft only under their unique edit key", () => {
  const values = new Map([["shopping_cart:edit_payload:v2:other","other order"]]);
  const storage = { setItem:(key,value) => values.set(key,value) };
  for (const type of ["request-products", "withdraw-products", "request-maintenance"]) {
    const link = parseOrderRevisionLink({...target,type});
    const draft = {...response,orderType:link.orderType};
    assert.ok(storeRevisionEditTransfer(draft,link,[storage],type,1000));
    const payload = JSON.parse(values.get("shopping_cart:edit_payload:v2:"+type));
    assert.equal(payload.editToken,response.editToken);
    assert.equal(payload.revisionEdit,true);
    assert.equal(payload.orderType,link.orderType);
    assert.deepEqual(payload.products,response.products);
    assert.equal(payload.requestedDeliveryDate,response.requestedDeliveryDate);
    assert.equal(payload.ts,1000);
  }
  assert.equal(values.get("shopping_cart:edit_payload:v2:other"),"other order");
  assert.equal(values.size,4);
  assert.equal(storeRevisionEditTransfer({...response,revisionEdit:false},parseOrderRevisionLink(target),[storage],"bad"),false);
  assert.equal(storeRevisionEditTransfer({...response,products:response.products.slice(0,1)},parseOrderRevisionLink(target),[storage],"bad"),false);
  assert.equal(values.size,4);
});
test("authenticated POST and login continuation keep the same revision; navigation bypasses the orders list", async () => {
  assert.match(api,/getDirectAccountGate\(\["Current Orders"\]\)/);
  assert.match(api,/if \(!gate.ok\) return noStore/);
  assert.match(api,/initializeReturnedOrderRevisionDirect\(\{ account: gate.account, link:/);
  assert.match(api,/private, no-store/);
  assert.match(client,/response.status === 401/);
  assert.match(client,/encodeURIComponent\(revisionEntryPath\(link\)\)/);
  assert.match(client,/window.location.replace\(`\/next\/orders\/new\/\$\{link.type\}\?edit=1&editKey=/);
  assert.doesNotMatch(client,/tab=under-supervision|window.location.replace\(`\/next\/orders\/\$\{link.type\}/);
});
