import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { legacyFeaturePreview } from "../lib/users-center-legacy-permission-preview.mjs";
import { orderScopeFor, ownerInOrderScope, orderCardAllows } from "../lib/order-data-scope.mjs";
import { validHistoryNumber } from "../lib/order-history-policy.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const registry = await import("data:text/javascript;base64," + Buffer.from(read("lib/feature-permissions-registry.js")).toString("base64"));
const { featureAllowed, FEATURE_DEFINITIONS, ACTIVE_PILOT_FEATURE_KEYS, isKnownFeature } = registry;
const grant = (allowed = true, scope = "all") => ({ allowed, scope });
const ops = "orders.operations", review = "orders.review";
const account = grants => ({ teamMemberId: "owner-a", featureAccess: { mode: "enforced", grants } });
const profile = (module, details, history = true) => ({
  [module + ".view"]: grant(), [module + "." + details]: grant(), [module + ".history"]: grant(history),
});

test("both permissions are visible in Access and legacy edit never defaults history ON", () => {
  for (const module of [review, ops]) {
    const key = module + ".history";
    assert.ok(isKnownFeature(key));
    assert.ok(ACTIVE_PILOT_FEATURE_KEYS.includes(key));
    assert.equal(FEATURE_DEFINITIONS.find(x => x.key === key)?.module, module);
    assert.equal(FEATURE_DEFINITIONS.find(x => x.key === key)?.label, "View order history");
    for (const accessLevel of ["view", "edit", "admin"]) {
      assert.equal(legacyFeaturePreview({ isEnabled: true, accessLevel }, key), false);
    }
    assert.equal(featureAllowed({}, key), false);
    assert.equal(featureAllowed({ featureAccess: { mode: "legacy" } }, key), false);
    assert.equal(featureAllowed(account({}), key), false);
  }
});

test("independent, explicit history grants require view and details and respect revocation", () => {
  for (const [module, details, other] of [[review, "view_details", ops], [ops, "details", review]]) {
    const key = module + ".history";
    const grants = profile(module, details);
    assert.equal(featureAllowed(account(grants), key), true);
    assert.equal(featureAllowed(account(grants), other + ".history"), false);
    for (const deny of [module + ".view", module + "." + details, key]) {
      assert.equal(featureAllowed(account({ ...grants, [deny]: grant(false) }), key), false);
    }
    const absent = { ...grants }; delete absent[key];
    assert.equal(featureAllowed(account(absent), key), false);
    assert.equal(featureAllowed(account({ [key]: grant() }), key), false);
  }
  assert.equal(featureAllowed(account({ ...profile(ops, "details"), [ops + ".__legacy"]: grant() }), ops + ".history"), false);
  assert.equal(featureAllowed(account({ ...profile(review, "view_details"), [review + ".history"]: grant(true, "team") }), review + ".history"), false);
});

test("operations history independently respects Own/Team/All and intersects view and detail scopes", () => {
  const grants = { ...profile(ops, "details"), [ops + ".__scoped"]: grant(), [ops + ".history"]: grant(true, "own") };
  const a = account(grants);
  assert.equal(featureAllowed(a, ops + ".history"), true);
  assert.equal(orderScopeFor(a, ops + ".history"), "own");
  const policy = { self: "owner-a", visibleIds: ["owner-a", "owner-b"], scopes: { history: "own" } };
  assert.equal(orderCardAllows(policy, "history", { items: [{ createdById: "owner-a" }] }), true);
  assert.equal(orderCardAllows(policy, "history", { items: [{ createdById: "owner-b" }] }), false);
  assert.equal(orderCardAllows(policy, "history", { items: [{ createdById: "owner-a" }, { createdById: "owner-b" }] }), false);
  assert.equal(orderScopeFor(account({ ...grants, [ops + ".view"]: grant(true, "own"), [ops + ".history"]: grant() }), ops + ".history"), "own");
});

function loadFixture({ rows, reviewerIds = ["owner-a"], scopes = {}, changed = false }) {
  let reads = 0, scopeCalls = [], reviewerCalls = 0, identity;
  const source = read("lib/order-history-server.js")
    .replace(/^import .*;$/gm, "").split("// Resolve from persisted component IDs")[0]
    .replace("export async function loadOrderHistory", "async function loadOrderHistory");
  const load = vm.runInNewContext(source + "\nloadOrderHistory", {
    process: { env: {} }, validHistoryNumber,
    select: async () => rows,
    resolveOrderScope: async (_account, key) => { scopeCalls.push(key); return scopes[key] || { scope: "all" }; },
    visibleOrderRow: (row, policy) => ownerInOrderScope(row, policy.scope, policy.visibleIds),
    getReviewerVisibility: async (_account, options) => { reviewerCalls++; assert.equal(options.fresh, true); return { ids: reviewerIds }; },
    rpc: async (_name, args) => { reads++; identity = args.p_identity; return changed ? { changed: true } : { events: [] }; },
  });
  return { load, stats: () => ({ reads, scopeCalls, reviewerCalls, identity }) };
}
const row = (id, owner = "owner-a", issue = "") => ({ id, team_member_id: owner, issue_description: issue });

test("Review verifies every component owner with fresh school assignments; no Operations grant is needed", async () => {
  const f = loadFixture({ rows: [row("c1"), row("c2")] });
  const result = await f.load(account(profile(review, "view_details")), "190", { audience: "review" });
  assert.deepEqual(result.events, []);
  assert.equal(f.stats().reviewerCalls, 1);
  assert.equal(f.stats().scopeCalls.length, 0);
  assert.equal(f.stats().reads, 1);
  assert.equal(JSON.stringify(f.stats().identity), JSON.stringify([{ id: "c1", owner: "owner-a" }, { id: "c2", owner: "owner-a" }]));
  for (const rows of [[row("1", "owner-b")], [row("1"), row("2", "owner-b")], [row("1", "")], [row("1", "owner-a", "Created from proposal: 8")]]) {
    const denied = loadFixture({ rows });
    await assert.rejects(denied.load({}, "190", { audience: "review" }), { status: 403 });
    assert.equal(denied.stats().reads, 0);
  }
  const denied = loadFixture({ rows: [row("1")], reviewerIds: [] });
  await assert.rejects(denied.load({}, "190", { audience: "review" }), { status: 403 });
  assert.equal(denied.stats().reads, 0);
});

test("Operations intersects three authorization scopes before calling the identity-guarded RPC", async () => {
  for (const action of ["view", "details", "history"]) {
    const f = loadFixture({ rows: [row("1"), row("2", "owner-b")], scopes: { [ops + "." + action]: { scope: "own", visibleIds: ["owner-a"] } } });
    await assert.rejects(f.load({}, "190"), { status: 403 });
    assert.equal(f.stats().reads, 0);
    assert.deepEqual(f.stats().scopeCalls, [ops + ".view", ops + ".details", ops + ".history"]);
  }
  const f = loadFixture({ rows: [row("1"), row("2", "owner-b")], scopes: { [ops + ".history"]: { scope: "team", visibleIds: ["owner-a", "owner-b"] } } });
  assert.deepEqual((await f.load({}, "190")).events, []);
  const changed = loadFixture({ rows: [row("1")], changed: true });
  await assert.rejects(changed.load({}, "190"), { status: 409 });
});

test("real handlers gate page, view, details, and history before reading; audience cannot be selected by query", async () => {
  for (const [name, module, details, pages] of [
    ["review", review, "view_details", ["Orders Review"]],
    ["operations", ops, "details", ["Requested Orders", "Operations Orders"]],
  ]) {
    const source = read("app/api/orders/" + name + "/history/route.js")
      .replace(/^import .*;$/gm, "").replace(/^export const /gm, "const ").replace("export async function GET", "async function GET");
    let requestAccount, calls = 0, pageAllowed = true;
    const handler = vm.runInNewContext(source + "\nGET", {
      URL,
      NextResponse: { json: (data, init) => ({ data, ...init }) },
      getLegacyAccountGate: async required => {
        assert.equal(JSON.stringify(required), JSON.stringify(pages));
        return pageAllowed ? { ok: true, account: requestAccount } : { ok: false, status: 403 };
      },
      featureGate: (gate, key) => !gate.ok || featureAllowed(gate.account, key) ? gate : { ok: false, status: 403 },
      loadOrderHistory: async (_account, number, options) => { calls++; assert.equal(number, "190"); assert.equal(options?.audience || "operations", name); return { events: [] }; },
    });
    const request = { url: "https://example.test/history?number=190&audience=" + (name === "review" ? "operations" : "review") };
    requestAccount = account(profile(module, details, false));
    assert.equal((await handler(request)).status, 403);
    assert.equal(calls, 0);
    requestAccount = account(profile(module, details));
    pageAllowed = false;
    assert.equal((await handler(request)).status, 403);
    assert.equal(calls, 0);
    pageAllowed = true;
    const result = await handler(request);
    assert.equal(result.status, 200);
    assert.match(result.headers["Cache-Control"], /private, no-store/);
    assert.equal(calls, 1);
  }
});

test("both detail dialogs show only an authorized icon beside Download and open the shared timeline", () => {
  for (const name of ["OperationsOrdersHeavyModals", "OrdersReviewHeavyModals"]) {
    const ui = read("components/orders/" + name + ".jsx");
    assert.match(ui, /const canHistory = permissions\.history === true/);
    const button = ui.indexOf('aria-label="Order history"');
    assert.ok(button > ui.indexOf('aria-label="Download"'));
    assert.ok(button < ui.indexOf("<OrderSortButton", button));
    assert.match(ui, /canHistory && historyNumber \? <button[^>]+aria-label="Order history"/);
    assert.match(ui, /historyOpen && canHistory && historyNumber \? <OrderHistoryTimeline/);
    assert.match(ui, /if \(historyOpen && canHistory\) \{ setHistoryOpen\(false\); return; \}/);
    if (name.startsWith("OrdersReview")) assert.match(ui, /<OrderHistoryTimeline[^>]+audience="review"/);
  }
  const op = read("components/orders/OperationsOrdersPage.jsx");
  assert.match(op, /history: "orders.operations.history"/);
  assert.match(op, /\["history", "orders.operations.history"\]/);
  assert.match(op, /\["details", "export", "history"\]/);
  const client = read("components/orders/OrdersReviewClient.jsx");
  assert.match(client, /\["view_details", "history"/);
  assert.match(read("components/orders/OrderHistoryTimeline.jsx"), /audience === "review" \? "\/next\/api\/orders\/review\/history" : "\/next\/api\/orders\/operations\/history"/);
});

const current = "orders.my";
const currentProfile = (overrides = {}) => ({
  ...profile(current, "view_details"),
  [current + ".__enforced"]: grant(),
  ...overrides,
});
test("Current Orders has a distinct opt-in history permission and requires its enforced View/Details grants", () => {
  const key = current + ".history";
  assert.ok(isKnownFeature(key));
  assert.ok(ACTIVE_PILOT_FEATURE_KEYS.includes(key));
  assert.equal(FEATURE_DEFINITIONS.find(x => x.key === key)?.label, "View order history");
  for (const accessLevel of ["view", "edit", "admin"]) {
    assert.equal(legacyFeaturePreview({ isEnabled: true, accessLevel }, key), false);
  }
  assert.equal(featureAllowed({}, key), false);
  assert.equal(featureAllowed(account(profile(current, "view_details")), key), false);
  assert.equal(featureAllowed(account(currentProfile()), key), true);
  for (const suffix of [".view", ".view_details", ".history", ".__enforced"]) {
    assert.equal(featureAllowed(account(currentProfile({ [current + suffix]: grant(false) })), key), false);
  }
  assert.equal(featureAllowed(account(profile(ops, "details")), key), false);
  assert.equal(featureAllowed(account(profile(review, "view_details")), key), false);
  const scoped = account(currentProfile({ [current + ".__scoped"]: grant(), [key]: grant(true, "own") }));
  assert.equal(featureAllowed(scoped, key), true);
  assert.equal(orderScopeFor(scoped, key), "own");
});

test("Current history validates every saved owner, defaults to own, and intersects scoped access", async () => {
  const a = account(currentProfile());
  const keys = [".view", ".view_details", ".history"].map(suffix => current + suffix);
  const unscoped = Object.fromEntries(keys.map(key => [key, { scope: null }]));
  const own = loadFixture({ rows: [row("1"), row("2")], scopes: unscoped });
  assert.deepEqual((await own.load(a, "190", { audience: "current" })).events, []);
  assert.deepEqual(own.stats().scopeCalls, keys);
  assert.equal(own.stats().reviewerCalls, 0);
  assert.equal(JSON.stringify(own.stats().identity), JSON.stringify([{ id: "1", owner: "owner-a" }, { id: "2", owner: "owner-a" }]));
  for (const rows of [[row("1", "owner-b")], [row("1"), row("2", "owner-b")], [row("1", "")]]) {
    const f = loadFixture({ rows, scopes: unscoped });
    await assert.rejects(f.load(a, "190", { audience: "current" }), { status: 403 });
    assert.equal(f.stats().reads, 0);
  }
  const missing = loadFixture({ rows: [row("1")], scopes: unscoped });
  await assert.rejects(missing.load({}, "190", { audience: "current" }), { status: 403 });
  for (const key of keys) {
    const f = loadFixture({ rows: [row("1"), row("2", "owner-b")], scopes: { [key]: { scope: "own", visibleIds: ["owner-a"] } } });
    await assert.rejects(f.load(a, "190", { audience: "current" }), { status: 403 });
    assert.equal(f.stats().reads, 0);
  }
  const team = loadFixture({ rows: [row("1"), row("2", "owner-b")], scopes: { [current + ".history"]: { scope: "team", visibleIds: ["owner-a", "owner-b"] } } });
  assert.deepEqual((await team.load(a, "190", { audience: "current" })).events, []);
  const unknownOwner = loadFixture({ rows: [row("1", "")] });
  await assert.rejects(unknownOwner.load(a, "190", { audience: "current" }), { status: 403 });
  assert.equal(unknownOwner.stats().reads, 0);
});

test("Current history handler checks page and every permission; query string cannot select a broader audience", async () => {
  const source = read("app/api/orders/current/history/route.js")
    .replace(/^import .*;$/gm, "").replace(/^export const /gm, "const ").replace("export async function GET", "async function GET");
  let requestAccount, calls = 0, pageAllowed = true;
  const handler = vm.runInNewContext(source + "\nGET", {
    URL, NextResponse: { json: (data, init) => ({ data, ...init }) },
    getLegacyAccountGate: async required => {
      assert.equal(JSON.stringify(required), JSON.stringify(["Current Orders"]));
      return pageAllowed ? { ok: true, account: requestAccount } : { ok: false, status: 403 };
    },
    featureGate: (gate, key) => !gate.ok || featureAllowed(gate.account, key) ? gate : { ok: false, status: 403 },
    loadOrderHistory: async (_account, number, options) => { calls++; assert.equal(number, "190"); assert.equal(options.audience, "current"); return { events: [] }; },
  });
  const request = { url: "https://example.test/history?number=190&audience=operations" };
  for (const key of [".view", ".view_details", ".history"]) {
    requestAccount = account(currentProfile({ [current + key]: grant(false) }));
    assert.equal((await handler(request)).status, 403);
  }
  requestAccount = account(currentProfile());
  pageAllowed = false;
  assert.equal((await handler(request)).status, 403);
  assert.equal(calls, 0);
  pageAllowed = true;
  const result = await handler(request);
  assert.equal(result.status, 200);
  assert.match(result.headers["Cache-Control"], /private, no-store/);
  assert.equal(calls, 1);
});

test("Current order modal uses the same icon-only toolbar, frame, reason, total, and timeline as Operations", () => {
  const ui = read("components/orders/CurrentOrdersHeavyModals.jsx");
  assert.match(ui, /import layout from "\.\/OperationsOrderLayout.module.css"/);
  assert.match(ui, /group\.orderIdLabel \|\| typeMeta\.label/);
  assert.match(ui, /useState\("no-tag"\)/);
  const history = ui.indexOf('aria-label="Order history"');
  assert.ok(history > ui.indexOf('aria-label="Download"'));
  assert.ok(history < ui.indexOf("<OrderSortButton", history));
  assert.ok(history < ui.indexOf('aria-label="Order summary"'));
  assert.match(ui, /canHistory && historyNumber \? <button/);
  assert.match(ui, /audience="current"/);
  assert.match(ui, /layout\.quantity/);
  assert.match(ui, /layout\.componentsFrame/);
  assert.match(ui, /layout\.reason/);
  assert.match(ui, /layout\.grandTotal/);
  assert.match(ui, /<MaintenanceComponentCards/);
  assert.doesNotMatch(ui, /<StatusPill status=\{itemStatus\}/);
  assert.match(ui, /View rejection reason/);
  assert.match(read("components/orders/CurrentOrdersPage.jsx"), /history: "orders.my.history"/);
  assert.match(read("components/orders/OrderHistoryTimeline.jsx"), /audience === "current" \? "\/next\/api\/orders\/current\/history"/);
});
