import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WAREHOUSE_ORDER_PAGES, warehousePageForPath, warehouseLegacyDestination, warehouseInitialTab } from "../lib/warehouse-order-pages.mjs";
import { HANDOFF_WORKSPACE_TABS } from "../lib/order-handoff-view.mjs";
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const [requests, withdrawals] = WAREHOUSE_ORDER_PAGES;

test("Warehouse uses two independent canonical pages and distinct status groups", () => {
  const tests = [
    [requests, ["To Prepare", "Ready", "Collected"], "preparing"],
    [withdrawals, ["Incoming Returns", "Returns Received"], "withdrawal_receiving"],
  ];
  for (const [page, labels, firstTab] of tests) {
    assert.equal(warehousePageForPath(page.route), page);
    assert.equal(warehousePageForPath(page.route.slice(5) + "/"), page);
    assert.equal(warehouseInitialTab(page), firstTab);
    assert.deepEqual(HANDOFF_WORKSPACE_TABS[page.tabGroup].map(item => item.label), labels);
    const route = read("app" + page.route.slice(5) + "/page.jsx");
    assert.match(route, /<OrderHandoffPage mode="warehouse" workspace=\{workspace\}/);
  }
  assert.equal(warehousePageForPath("/next/warehouse-orders"), null);
  assert.equal(warehousePageForPath("/next/operations-orders/withdraw-products"), null);
  assert.equal(warehouseInitialTab(requests, "withdrawal_received"), "preparing");
  assert.equal(warehouseInitialTab(withdrawals, "collected"), "withdrawal_receiving");
  assert.equal(warehouseInitialTab(withdrawals, ["withdrawal_received","ready"]), "withdrawal_received");
});

test("The old Warehouse entry still works and old status links land on the right page", () => {
  assert.equal(warehouseLegacyDestination(), requests.route.slice(5));
  assert.equal(warehouseLegacyDestination({tab:"ready"}), requests.route.slice(5)+"?tab=ready");
  assert.equal(warehouseLegacyDestination({tab:"withdrawal_received",from:"notice"}), withdrawals.route.slice(5)+"?tab=withdrawal_received&from=notice");
  assert.equal(warehouseLegacyDestination({tab:"https://example.test"}), requests.route.slice(5));
});

test("The Warehouse dock opens its two-page sidebar and both children use the same protected APIs", () => {
  assert.match(read("components/AppShell.jsx"), /<ShoppingCartSidebarFlyout module="warehouse" account=\{account\}/);
  const flyout = read("components/orders/ShoppingCartSidebarFlyout.jsx");
  assert.match(flyout, /featureAllowed\(account, "orders.warehouse.view"\) \? WAREHOUSE_ORDER_PAGES : \[\]/);
  assert.match(flyout, /warehouse-orders-secondary-sidebar-next/);
  const page = read("components/orders/OrderHandoffPage.jsx");
  assert.match(page, /await handoffGate\(mode\)/);
  assert.match(page, /key=\{\x60\$\{activePath\}:\$\{initialTab\}\x60\}/);
  assert.match(read("components/orders/OrderHandoffClient.jsx"), /returns \? "\/next\/api\/orders\/warehouse\/withdrawal-receive" : "\/next\/api\/orders\/handoff"/);
});
