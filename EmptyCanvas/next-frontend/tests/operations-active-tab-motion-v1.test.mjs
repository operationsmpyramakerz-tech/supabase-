import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const client = read("components/orders/OperationsOrdersClient.jsx");
const wrapper = read("components/orders/OperationsTabMotion.jsx");
const css = read("components/orders/OperationsTabMotion.module.css");
const listCss = read("public/css/operations-orders-motion-v1.css");

test("Order workspaces wrap the existing connected tabs without changing their handler or list motion", () => {
  assert.match(client, /<OperationsTabMotion active=\{tab\} tabs=\{statusTabs\}>\s*<ConnectedOrderStatusTabs tabs=\{statusTabs\} active=\{tab\} onChange=\{changeTab\} label="Operations Orders status" \/>\s*<\/OperationsTabMotion>/);
  for (const filename of ["CurrentOrdersClient.jsx", "OrdersReviewClient.jsx", "MaintenanceOrdersClient.jsx", "OrderHandoffClient.jsx"]) {
    assert.match(read(`components/orders/${filename}`), /<OperationsTabMotion active=\{tab\}/);
  }
  assert.doesNotMatch(read("components/orders/ConnectedOrderStatusTabs.jsx"), /OperationsTabMotion/);
  assert.match(client, /<div key=\{tab\} ref=\{tabPanelRef\} className="co-cards" id="requested-list">/);
  assert.match(listCss, /@keyframes erpOperationsTabSlideIn/);
  assert.match(client, /listLoading \? <OrdersListLoading/);
  assert.match(client, /<OperationsOrderSheet/);
});

test("a single accessible-decoration-only pill is portaled to the existing rail", () => {
  assert.match(wrapper, /createPortal\(\s*<span ref=\{pillRef\} className=\{styles.selectionPill\} data-operations-active-pill aria-hidden="true">/);
  assert.match(wrapper, /<ClassicOrderIcon name=\{selected.icon\}/);
  assert.match(wrapper, /<span className=\{styles.label\}>\{selected.label\}<\/span>/);
  assert.match(wrapper, /querySelector\('\[role="tablist"\]'\)/);
  assert.match(wrapper, /querySelector\('\[role="tab"\]\[aria-selected="true"\]'\)/);
  assert.match(css, /\.scope\s*\{\s*display: contents;/);
  assert.match(css, /pointer-events: none/);
  assert.doesNotMatch(wrapper, /setTimeout|setInterval|fetch\(|onChange\(|setTab\(/);
});

test("measurement is rail-relative, observes responsive size, and leaves a no-JS fallback", () => {
  const fn = wrapper.slice(wrapper.indexOf("    const syncGeometry ="), wrapper.indexOf("    // On first paint"));
  const style = new Map();
  const pill = { style: { getPropertyValue: name => style.get(name), setProperty: (name, value) => style.set(name, value) } };
  const rail = { dataset: {}, getBoundingClientRect: () => ({ left: -210, top: 80 }) };
  const button = { getBoundingClientRect: () => ({ left: 10.125, top: 85, width: 115.375, height: 42 }) };
  new Function("pill", "rail", "button", fn + "\nsyncGeometry();")(pill, rail, button);
  assert.equal(style.get("--operations-pill-x"), "220.13px");
  assert.equal(style.get("--operations-pill-y"), "5px");
  assert.equal(style.get("--operations-pill-width"), "115.38px");
  assert.equal(style.get("--operations-pill-height"), "42px");
  assert.equal(rail.dataset.operationsPillReady, "true");
  assert.match(wrapper, /previousActiveRef\.current !== null && previousActiveRef\.current !== active/);
  assert.match(wrapper, /new ResizeObserver\(syncGeometry\)/);
  assert.match(wrapper, /observer\?\.disconnect/);
  assert.match(css, /data-operations-pill-ready="true"[^\{]+\{[^}]+background: transparent/);
});

test("smooth width and position morph uses inherited theme color and respects reduced motion", () => {
  assert.match(css, /background: var\(--tabs-selected, #101624\)/);
  assert.match(css, /transition: transform 340ms[\s\S]*width 340ms/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*transition: none;[\s\S]*animation: none;/);
});
