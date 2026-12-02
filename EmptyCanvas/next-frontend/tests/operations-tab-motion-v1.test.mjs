import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const client = read("components/orders/OperationsOrdersClient.jsx");
const css = read("public/css/operations-orders-motion-v1.css");
const source = client.slice(client.indexOf("  const tabPanelRef"), client.indexOf("  function changeTab(value)"));

function motionHarness(initialTab = "all", maintenance = false) {
  const statusTabs = ["all", maintenance ? "approved" : "pickup", "received", "delivered", "archive"].map(key => ({ key }));
  let previousTabRef = { current: initialTab };
  let tabPanelRef = { current: { dataset: {} } };
  const evaluate = new Function("useRef", "useLayoutEffect", "tab", "statusTabs", source);
  return {
    render(tab, replacePanel = true) {
      if (replacePanel) tabPanelRef.current = { dataset: {} };
      let index = 0;
      evaluate(() => index++ === 0 ? tabPanelRef : previousTabRef, effect => effect(), tab, statusTabs);
      return tabPanelRef.current.dataset.operationsTabMotion;
    }
  };
}

test("tab animation follows tab order in both directions, without initial replay", () => {
  const h = motionHarness();
  assert.equal(h.render("all"), undefined);
  assert.equal(h.render("pickup"), "forward");
  assert.equal(h.render("received"), "forward");
  assert.equal(h.render("archive"), "forward");
  assert.equal(h.render("delivered"), "backward");
  assert.equal(h.render("all"), "backward");
  assert.equal(h.render("all"), undefined);
});

test("maintenance tabs use their actual Approved key; rapid switching follows latest active tab", () => {
  const h = motionHarness("all", true);
  assert.equal(h.render("approved"), "forward");
  assert.equal(h.render("archive"), "forward");
  assert.equal(h.render("approved"), "backward");
  assert.equal(h.render("delivered"), "forward");
  assert.equal(h.render("delivered", false), "forward"); // same DOM; no restart
  assert.equal(h.render("all"), "backward");
});

test("only list surface is keyed; existing requests, loader, controls and details stay in place", () => {
  assert.match(client, /<ConnectedOrderStatusTabs tabs=\{statusTabs\} active=\{tab\} onChange=\{changeTab\}/);
  assert.match(client, /<div key=\{tab\} ref=\{tabPanelRef\} className="co-cards" id="requested-list">/);
  assert.match(client, /listLoading \? <OrdersListLoading orderType=\{orderType\}/);
  assert.match(client, /<OperationsOrderSheet/);
  assert.doesNotMatch(source, /setTimeout|setInterval|fetch\(|setListLoading|changeTab\(|setTab\(/);
  const changeTab = client.slice(client.indexOf("  function changeTab(value)"), client.indexOf('  const [query'));
  assert.match(changeTab, /listAbortRef\.current\?\.abort\(\)/);
  assert.match(changeTab, /\+\+listRequestRef\.current/);
  assert.match(changeTab, /setTab\(value\)/);
});

test("short direction-specific animation replaces long entrance delays and respects reduced motion", () => {
  assert.match(css, /data-operations-tab-motion="forward"[^\{]*\{\s*--erp-operations-tab-x: 18px/);
  assert.match(css, /data-operations-tab-motion="backward"[^\{]*\{\s*--erp-operations-tab-x: -18px/);
  assert.match(css, /animation: erpOperationsTabSlideIn 300ms/);
  assert.match(css, /animation: erpOperationsTabResultIn 200ms[^;]*;\s*animation-delay: 0ms/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*data-operations-tab-motion\][\s\S]*animation: none !important/);
  assert.match(read("app/operations-orders/layout.jsx"), /operations-orders-motion-v1\.css\?v=directional-tabs-v1/);
});
