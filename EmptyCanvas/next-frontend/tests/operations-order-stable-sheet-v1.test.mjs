import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = name => readFileSync(new URL(`../components/orders/${name}.jsx`, import.meta.url), "utf8");
const client = read("OperationsOrdersClient");
const sheet = read("OperationsOrderSheet");
const heavy = read("OperationsOrdersHeavyModals");

test("loading and resolved details share the same permanent sheet and body lock", () => {
  assert.match(client, /\(selected \|\| openingGroup\) \? \(\s*<OperationsOrderSheet/);
  assert.match(client, /group=\{selected \|\| openingGroup\}/);
  assert.match(client, /loading=\{!visibleOrder \|\| !HeavyModals \|\| !orderDialog\}/);
  assert.doesNotMatch(client, /OrderDetailsLoadingOverlay|dynamic\(loadOperationsOrdersHeavyModals/);
  assert.match(sheet, /document\.body\.classList\.add\("co-modal-open"\)/);
  assert.match(sheet, /document\.body\.classList\.remove\("co-modal-open"\)/);
  assert.match(sheet, /aria-busy=\{loading \? true : undefined\}/);
  assert.match(sheet, /\{loading \? <LoadingContent group=\{group\} \/> : null\}/);
  assert.match(heavy, /createPortal\(\s*<OrderModal/);
  assert.match(heavy, /,\s*orderDialog\s*\)/);
});

const routine = client.slice(client.indexOf("  async function openOrderDetails("), client.indexOf("  function prefetchOrderDetails("));
function harness({ tab = "all", detailsAllowed = true, matching = true } = {}) {
  let state = { opening: null, selected: null, component: null, notice: null };
  const frames = [];
  let resolveDetails, rejectDetails, resolveModule;
  const detail = { key: "order:191", orderIdLabel: "ORD-191" };
  const detailPromise = new Promise((resolve, reject) => { resolveDetails = resolve; rejectDetails = reject; });
  const modulePromise = new Promise(resolve => { resolveModule = resolve; });
  const capture = (key, value) => { state[key] = value; frames.push({ ...state }); };
  const dependencies = {
    permissions: { details: detailsAllowed }, scopePolicy: null,
    orderCardAllows: () => true,
    isProductFulfillment: () => true,
    markOrderOpenStarted: () => 1,
    openRequestRef: { current: 0 },
    setOpeningGroup: value => capture("opening", value),
    setSelected: value => capture("selected", value),
    setHeavyModals: value => capture("component", value()),
    loadOrderAndModalWithMetrics: async ({ loadDetails, loadModal }) => (await Promise.all([loadDetails({ attemptId: 1 }), loadModal()]))[0],
    detailsLoaderRef: { current: { get: () => detailPromise } },
    loadOperationsOrdersHeavyModals: () => modulePromise,
    tab, groupMatchesTab: () => matching,
    cancelOrderOpenTimer: () => {},
    setNotice: value => capture("notice", value),
    window: { setTimeout: () => {} },
    setEditMode: () => {}, setDeleteConfirm: () => {},
  };
  const fns = new Function(...Object.keys(dependencies), routine + "\nreturn { openOrderDetails, closeOrderDetails };")(...Object.values(dependencies));
  return { ...fns, detail, state, frames, resolveDetails, resolveModule, rejectDetails };
}

test("a slow initial code import cannot close the sheet or mount a second lazy wrapper", async () => {
  const h = harness();
  const open = h.openOrderDetails(h.detail);
  h.resolveDetails(h.detail);
  await Promise.resolve();
  assert.equal(h.state.opening, h.detail);
  assert.equal(h.state.selected, null);
  const resolvedComponent = () => null;
  h.resolveModule({ default: resolvedComponent });
  await open;
  assert.equal(h.state.component, resolvedComponent);
  assert.equal(h.state.selected, h.detail);
  assert.equal(h.state.opening, null);
  assert.ok(h.frames.every(frame => frame.opening || frame.selected));
});

test("closing during the first load invalidates late detail and module responses", async () => {
  const h = harness();
  const open = h.openOrderDetails(h.detail);
  h.closeOrderDetails();
  h.resolveDetails(h.detail);
  h.resolveModule({ default: () => null });
  await open;
  assert.equal(h.state.opening, null);
  assert.equal(h.state.selected, null);
  assert.equal(h.state.component, null);
});

test("failed data request releases loading without exposing details", async () => {
  const h = harness();
  const open = h.openOrderDetails(h.detail);
  h.resolveModule({ default: () => null });
  h.rejectDetails(new Error("Fixture error"));
  await open;
  assert.equal(h.state.opening, null);
  assert.equal(h.state.selected, null);
  assert.equal(h.state.notice, "Fixture error");
});

test("permission and stale pickup guards are retained", async () => {
  const denied = harness({ detailsAllowed: false });
  await denied.openOrderDetails(denied.detail);
  assert.equal(denied.frames.length, 0);
  const stale = harness({ tab: "pickup", matching: false });
  const pending = stale.openOrderDetails(stale.detail);
  stale.resolveDetails(stale.detail);
  stale.resolveModule({ default: () => null });
  await pending;
  assert.equal(stale.state.opening, null);
  assert.equal(stale.state.selected, null);
  assert.match(stale.state.notice, /no longer ready for pickup/);
});
