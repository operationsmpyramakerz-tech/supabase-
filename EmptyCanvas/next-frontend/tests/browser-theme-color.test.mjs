import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPERATIONS_ORDER_PAGES } from "../lib/operations-order-pages.mjs";
import { browserThemeColor, syncBrowserThemeColor } from "../lib/browser-theme-color.mjs";

test("only Events and Operations Orders list routes use page gray in light mode", () => {
  for (const path of ["/events-calendar", "/next/events-calendar", "/next/events-calendar/"])
    assert.equal(browserThemeColor(path, "light"), "#eff0f2");
  for (const path of ["/operations-orders", "/next/operations-orders", ...OPERATIONS_ORDER_PAGES.flatMap(({route})=>[route, route.slice(5), route+"/"])])
    assert.equal(browserThemeColor(path, "light"), "#eff0f2");
  for (const path of [null, "/", "/next/home", "/next/events-calendar/approval", "/next/event-team", "/next/orders", "/next/warehouse-orders/request-products", "/next/operations-orders/purchase-requisition", "/next/operations-orders/purchase-requisition/approval"])
    assert.equal(browserThemeColor(path, "light"), "#ffffff");
});

test("dark mode and route transitions preserve the normal contrast colors", () => {
  const meta = { content: "#ffffff" };
  const root = { dataset: { theme: "light" }, ownerDocument: { getElementById: () => meta } };
  syncBrowserThemeColor("/events-calendar", root);
  assert.equal(meta.content, "#eff0f2");
  root.dataset.theme = "dark";
  syncBrowserThemeColor("/next/operations-orders/request-products", root);
  assert.equal(meta.content, "#080b11");
  syncBrowserThemeColor("/orders", root);
  assert.equal(meta.content, "#080b11");
  root.dataset.theme = "light";
  syncBrowserThemeColor("/orders", root);
  assert.equal(meta.content, "#ffffff");
});

test("the gray pilot paints only the scoped light Operations canvas, including loading", () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const css = read("public/css/operations-orders-canvas-v1.css");
  assert.match(css,/--operations-orders-page-canvas: #eff0f2;/);
  assert.match(css,/> :is\(\.main-header\.dash-header, main\.container-full-width\.next-classic-page-content\)/);
  assert.ok(css.split("\n").filter(line=>line.startsWith("html")).every(line=>line.startsWith('html[data-theme="light"] body.next-classic-shell-active.operations-orders-page.operations-orders-canvas-gray')));
  assert.doesNotMatch(css,/\.co-card|\.sidebar|\.orders-toolbar/);
  assert.match(read("components/orders/OperationsOrdersPage.jsx"),/pageStyles=\{\[[^\]]*OPERATIONS_ORDERS_CANVAS_STYLE/);
  assert.match(read("components/orders/ClassicOrdersLoading.jsx"),/operations && <link rel="stylesheet" href=\{OPERATIONS_ORDERS_CANVAS_STYLE\}/);
  assert.match(read("app/layout.jsx"),/grayPaths=\$\{JSON.stringify\(grayBrowserThemePaths\)\}/);
});

test("mobile Operations list shortens only the padding below the header", () => {
  const css = readFileSync(new URL("../public/css/operations-orders-canvas-v1.css", import.meta.url), "utf8");
  const spacing = css.split("@media (max-width: 768px)")[1];
  assert.match(spacing, /body\.next-classic-shell-active\.operations-orders-page\.operations-orders-canvas-gray .* > main\.next-classic-page-content\s*\{\s*padding-block-start: 0 !important;/);
  assert.doesNotMatch(spacing, /\.main-header|\.co-card|\.sidebar|margin/);
});
