import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPERATIONS_ORDER_PAGES } from "../lib/operations-order-pages.mjs";
import { browserThemeColor, syncBrowserThemeColor } from "../lib/browser-theme-color.mjs";

test("internal ERP routes share gray, while standalone and public routes keep white", () => {
  const workspaces = ["/home", "/orders", "/orders/request-products", "/orders/new/withdraw-products",
    "/orders-review", "/operations-orders", "/accounts-orders", "/warehouse-orders/request-products",
    "/maintenance-orders", "/procurement-orders", "/stocktaking", "/products", "/events-calendar",
    "/events-calendar/approval", "/event-team", "/expenses/users", "/operations-orders/purchase-requisition/approval",
    "/users-center", "/approval-settings", "/sla-settings", "/b2c/database/example",
    ...OPERATIONS_ORDER_PAGES.map(({route}) => route.slice(5)),
  ];
  for (const path of workspaces) for (const prefix of ["", "/next"])
    assert.equal(browserThemeColor(prefix + path + "/", "light"), "#eff0f2", path);
  for (const path of [null, "/", "/next/login", "/next/pwa-offline", "/next/pwa-start",
    "/next/event-team/join", "/next/event-team/join/instructor", "/next/label/kit/123", "/next/api/events",
    "/next/orders-other", "/next/_next/static/example.css"])
    assert.equal(browserThemeColor(path, "light"), "#ffffff", path);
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
  assert.equal(meta.content, "#eff0f2");
  syncBrowserThemeColor("/login", root);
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
  assert.match(read("app/layout.jsx"),/workspacePath=new RegExp\(\$\{JSON.stringify\(workspaceThemePath.source\)\}\)/);
});

test("mobile Operations list shortens only the padding below the header", () => {
  const css = readFileSync(new URL("../public/css/operations-orders-canvas-v1.css", import.meta.url), "utf8");
  const spacing = css.split("@media (max-width: 768px)")[1];
  assert.match(spacing, /body\.next-classic-shell-active\.operations-orders-page\.operations-orders-canvas-gray .* > main\.next-classic-page-content\s*\{\s*padding-block-start: 0 !important;/);
  assert.doesNotMatch(spacing, /\.main-header|\.co-card|\.sidebar|margin/);
});

test("shared canvas and compact spacing target workspace layers, not order cards, dock or dialogs", () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const css = read("public/css/erp-workspace-canvas-v1.css");
  assert.match(read("app/layout.jsx"),/href="\/next\/css\/erp-workspace-canvas-v1.css\?v=gray-compact-1"/);
  assert.match(css,/--erp-workspace-canvas: #eff0f2;/);
  assert.match(css,/\.next-classic-orders-parity :is\(#current-orders, #orders-list\)/);
  assert.doesNotMatch(css,/\.co-card|\.sidebar|\.co-modal|\.order-status-tab/);
  assert.match(css,/@media \(max-width: 768px\)[\s\S]*?main.next-classic-page-content \{\s*padding-block-start: 0 !important;/);
});
