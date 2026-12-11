import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = file => readFileSync(new URL("../components/orders/" + file, import.meta.url), "utf8");
const hook = read("useOrderTabListMotion.js");
const css = read("OrderTabListMotion.module.css");

for (const [file, tabs, handler, id] of [
  ["CurrentOrdersClient", "STATUS_TABS", "setTab", "orders-list"],
  ["OrdersReviewClient", "REVIEW_TABS", "setTab", "sv-list"],
  ["MaintenanceOrdersClient", "STATUS_TABS", "setTab", "requested-list"],
  ["OrderHandoffClient", "tabs", "changeTab", null],
]) {
  test(file + " preserves tab selection and animates only the keyed list", () => {
    const source = read(file + ".jsx");
    assert.ok(source.includes("useOrderTabListMotion(tab, " + tabs + ")"));
    const active = file === "CurrentOrdersClient" ? "stageTab" : "tab";
    assert.ok(source.includes("<OperationsTabMotion active={" + active + "} tabs={" + tabs + "}>"));
    assert.ok(source.includes("<ConnectedOrderStatusTabs tabs={" + tabs + "} active={" + active + "} onChange={" + handler + "}"));
    assert.ok(source.includes("</OperationsTabMotion>"));
    const list = '<div key={tab} ref={tabListMotion.ref} className={`co-cards ${tabListMotion.className}`}' + (id ? ' id="' + id + '"' : '') + '>';
    assert.ok(source.includes(list));
    assert.ok(source.includes("<OrdersListLoading"));
    assert.ok(source.includes("<OrdersEmptyState"));
  });
}

test("direction tracks configured order; initial render and ordinary updates do not animate", () => {
  let refs = [], cursor = 0, effect;
  const useRef = value => refs[cursor++] ?? (refs[cursor - 1] = { current: value });
  const useLayoutEffect = callback => { effect = callback; };
  const load = new Function("useRef", "useLayoutEffect", "styles", hook
    .replace(/^import .*$/gm, "").replace("export default function", "function") + "\nreturn useOrderTabListMotion;");
  const motion = load(useRef, useLayoutEffect, { list: "scoped-list" });
  const tabs = ["a", "b", "c"].map(key => ({ key }));
  let panel;
  function render(tab, remount = true) {
    cursor = 0;
    const result = motion(tab, tabs);
    if (remount) panel = { dataset: {} };
    result.ref.current = panel;
    effect();
    assert.equal(result.className, "scoped-list");
    return panel.dataset.orderTabMotion;
  }
  assert.equal(render("a"), undefined);
  assert.equal(render("b"), "forward");
  assert.equal(render("c"), "forward");
  assert.equal(render("a"), "backward");
  assert.equal(render("a", false), "backward");
  assert.equal(render("missing"), undefined);
  assert.doesNotMatch(hook, /fetch\(|setTimeout|setInterval/);
});
test("list uses Operations timings, overrides long entrance stagger only on tab changes, and respects reduced motion", () => {
  assert.match(css, /18px/);
  assert.match(css, /-18px/);
  assert.match(css, /300ms cubic-bezier\(\.22, 1, \.36, 1\) backwards/);
  assert.match(css, /200ms ease-out backwards/);
  assert.match(css, /animation-delay: 0ms !important/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /animation: none !important/);
  assert.match(read("OperationsTabMotion.module.css"), /340ms/);
});
test("Accounts/Warehouse do not animate stale cards from a different tab", () => {
  const source = read("OrderHandoffClient.jsx");
  assert.match(source, /displayedOrders=displayedTab === tab \? orders : \[\]/);
  assert.match(source, /setDisplayedTab\(nextTab\)/);
  assert.match(source, /displayedOrders\.map\(order=>/);
  assert.match(source, /!displayedOrders.length && loading \? <OrdersListLoading/);
  assert.match(source, /if\(version!==listVersion.current\)return;/);
});
