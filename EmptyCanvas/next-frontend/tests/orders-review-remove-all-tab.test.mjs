import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REVIEW_TABS, DEFAULT_REVIEW_TAB, REVIEW_ORDER_PAGES, loadInitialReviewPageForTab } from "../lib/review-order-pages.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const keys = ["not-started", "approved", "rejected", "archive"];

test("only the four existing status tabs are shown and Not Started comes first", () => {
  assert.deepEqual(REVIEW_TABS.map(tab => tab.key), keys);
  assert.deepEqual(REVIEW_TABS.map(tab => tab.icon), ["pause-circle", "check-circle", "x-circle", "archive"]);
  assert.equal(DEFAULT_REVIEW_TAB, keys[0]);
});

function fixture(matchingTab, opts = {}) {
  const calls = [];
  const load = async tab => {
    calls.push(tab);
    return { items: tab === matchingTab ? [{ id: "order" }] : [], pageInfo: { hasMore: tab === matchingTab, nextCursor: 12 } };
  };
  return { calls, result: loadInitialReviewPageForTab(load, opts) };
}

test("normal landing and old All bookmarks only load the Not Started page", async () => {
  for (const tab of [undefined, "all", "invalid"]) {
    const { calls, result } = fixture("not-started", { tab });
    const payload = await result;
    assert.deepEqual(calls, ["not-started"]);
    assert.equal(payload.initialTab, "not-started");
    assert.equal(payload.pageInfo.nextCursor, 12);
  }
});

test("existing status bookmarks load only their explicit status, even if empty", async () => {
  for (const tab of keys) {
    const { calls, result } = fixture("not-started", { tab, query: "ORD-194" });
    assert.equal((await result).initialTab, tab);
    assert.deepEqual(calls, [tab]);
  }
});

test("untyped or typed exact notification links find the appropriate visible tab", async () => {
  for (const [index, tab] of keys.entries()) {
    const { calls, result } = fixture(tab, { query: "ORD-194" });
    const payload = await result;
    assert.equal(payload.initialTab, tab);
    assert.deepEqual(payload.items, [{ id: "order" }]);
    assert.deepEqual(calls, keys.slice(0, index + 1));
  }
});

test("ordinary text search stays in Not Started; unknown exact order remains empty", async () => {
  const normal = fixture("approved", { query: "product" });
  assert.equal((await normal.result).initialTab, "not-started");
  assert.deepEqual(normal.calls, ["not-started"]);
  const missing = fixture(null, { query: "ORD-999" });
  assert.equal((await missing.result).initialTab, "not-started");
  assert.deepEqual(missing.calls, keys);
  assert.equal(await loadInitialReviewPageForTab(async () => null), null);
});

test("each route loader shows four tabs, and client initial data, reset and motion use the same status", () => {
  for (const slug of ["", ...REVIEW_ORDER_PAGES.map(page => "/" + page.key)]) {
    assert.match(read(`../app/orders-review${slug}/loading.jsx`), /tabs=\{4\}/);
  }
  const client = read("../components/orders/OrdersReviewClient.jsx");
  assert.match(client, /initialTab = DEFAULT_REVIEW_TAB/);
  assert.match(client, /useState\(initialTab\)/);
  assert.match(client, /setTab\(DEFAULT_REVIEW_TAB\)/);
  assert.doesNotMatch(client, /setTab\("all"\)|useState\("all"\)/);
  assert.match(client, /useOrderTabListMotion\(tab, REVIEW_TABS\)/);
  assert.match(client, /<ConnectedOrderStatusTabs tabs=\{REVIEW_TABS\} active=\{tab\} onChange=\{setTab\}/);
  for (const path of ["../app/orders-review/page.jsx", "../components/orders/OrdersReviewPage.jsx"]) {
    const page = read(path);
    assert.match(page, /tab: params\.tab, query: rawOrder/);
    assert.match(page, /initialTab=\{activePayload.initialTab\}/);
    assert.match(page, /initialQuery=\{rawOrder\}/);
  }
});
