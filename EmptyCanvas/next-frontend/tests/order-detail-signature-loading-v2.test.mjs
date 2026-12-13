import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readOrderApprovalSignatures } from "../components/orders/orderApprovalSignatureRequest.mjs";

const read = file => readFileSync(new URL("../components/" + file, import.meta.url), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));
const signs = [
  { ordinal: 1, name: "Approver 1", png: "one", decidedAt: "2026-12-02T11:00:00Z" },
  { ordinal: 2, name: "Approver 2", png: "two", decidedAt: "2026-12-02T12:00:00Z" },
];
const response = (orderNumber = "185", signatures = signs) => ({ ok: true, json: async () => ({ orderNumber, signatures }) });

test("every workspace holds its existing detail sheet until signatures settle, then passes the prepared cards into the first content render", () => {
  for (const name of ["CurrentOrdersClient", "OperationsOrdersClient", "OrdersReviewClient"]) {
    const src = read("orders/" + name + ".jsx");
    assert.match(src, /const visibleOrder = signaturesPending \? null : selected/);
    assert.match(src, /selected=\{(?:orderDialog \? )?visibleOrder(?: : null)?\}/);
    assert.match(src, /approvalSignatures=\{signatures\}/);
  }
  const gateways = read("orders/OrderHandoffClient.jsx");
  assert.match(gateways, /<AccountsOrderDetail[\s\S]+<WarehouseOrderDetail/);
  assert.match(gateways, /revision:order.revision/);
  const handoff = read("orders/HandoffOrderDetail.jsx");
  assert.match(handoff, /scope: mode[\s\S]+refreshKey: `\$\{order.revision\}/);
  assert.match(handoff, /loadingContent = loading \|\| signaturesPending/);
  assert.match(handoff, /loadingContent \? <HandoffLoadingBody\/>[\s\S]*<OrderApprovalSignatureCards signatures=\{approvalSignatures\}/);
  const panel = read("approvals/OrderSignPanel.jsx");
  assert.doesNotMatch(panel, /Checking signature approval/i);
  assert.match(panel, /surface==="review"&&!data&&!error\)\)return null/);
  assert.match(panel, /if\(busy\|\|clickedConfirm!==true/);
});

test("resolves all verified signatures together only after their images are ready", async t => {
  const decodes = [], states = [], calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => { calls.push({ url, opts }); return response(); });
  const originalImage = globalThis.Image;
  t.after(() => { if (originalImage === undefined) delete globalThis.Image; else globalThis.Image = originalImage; });
  globalThis.Image = class { decode() { return new Promise(resolve => decodes.push([this.src, resolve])); } };
  const body = JSON.stringify({ scope: "current", orderNumber: "185", orderIds: ["11", "12"] });
  const cancel = readOrderApprovalSignatures(body, "185", result => states.push(result));
  t.after(cancel);
  await tick();
  assert.equal(calls[0].url, "/next/api/orders/approval-signatures");
  assert.equal(calls[0].opts.body, body);
  assert.equal(calls[0].opts.cache, "no-store");
  assert.equal(decodes.length, 2);
  assert.equal(decodes[0][0], "data:image/png;base64,one");
  assert.deepEqual(states, []);
  decodes[0][1](); await tick();
  assert.deepEqual(states, []);
  decodes[1][1](); await tick();
  assert.deepEqual(states, [signs]);
});

test("unsigned, unauthorized, wrong order, and network errors all unblock detail without cards", async t => {
  const variants = [
    async () => ({ ok: true, json: async () => ({ signatures: [] }) }),
    async () => ({ ok: false, status: 403 }),
    async () => response("181"),
    async () => { throw new Error("offline"); },
  ];
  for (const load of variants) {
    const fetch = t.mock.method(globalThis, "fetch", load);
    const result = await new Promise(resolve => readOrderApprovalSignatures("{}", "185", resolve));
    assert.deepEqual(result, []);
    fetch.mock.restore();
  }
});

test("closing or switching aborts and ignores a late certificate, even if the response ignores abort", async t => {
  let resolveFetch, observedSignal;
  t.mock.method(globalThis, "fetch", (_, { signal }) => {
    observedSignal = signal;
    return new Promise(resolve => { resolveFetch = resolve; });
  });
  const states = [];
  const cancel = readOrderApprovalSignatures("{}", "185", value => states.push(value));
  cancel();
  assert.equal(observedSignal.aborted, true);
  resolveFetch(response());
  await tick();
  assert.deepEqual(states, []);
});

test("a stalled service releases the loader once and never appends a late signature", async t => {
  let resolveFetch, observedSignal;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", (_, { signal }) => {
    observedSignal = signal;
    return new Promise(resolve => { resolveFetch = resolve; });
  });
  const states = [];
  const cancel = readOrderApprovalSignatures("{}", "185", value => states.push(value));
  t.after(cancel);
  t.mock.timers.tick(5999);
  assert.deepEqual(states, []);
  t.mock.timers.tick(1);
  assert.equal(observedSignal.aborted, true);
  assert.deepEqual(states, [[]]);
  resolveFetch(response());
  await tick();
  assert.deepEqual(states, [[]]);
});
