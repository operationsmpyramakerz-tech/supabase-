import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const client=read("components/orders/OrderHandoffClient.jsx");
const shell=read("components/PersistentAppShell.jsx");
const nav=read("lib/navigation-config.js");
const styles=read("public/css/order-handoff-v1.css");

test("both handoff routes use persistent Operations Orders styling",()=>{
  for(const mode of ["accounts","warehouse"]){
    assert.match(shell,new RegExp('"/'+mode+'-orders": \\{[^\\n]+operations-orders-page order-handoff-page'));
  }
  assert.match(shell,/\["\/orders", "\/orders-review", "\/operations-orders", "\/accounts-orders", "\/warehouse-orders"\]\.includes\(localPath\)/);
  assert.match(client,/next-classic-orders-parity next-classic-operations-parity orders-workspace handoff-orders-workspace/);
  for(const shared of ["ConnectedOrderStatusTabs","OrderTypeBadge","OrdersEmptyState","OrdersListLoading","UnifiedOrderCreatorPopover"])
    assert.ok(client.includes("<"+shared));
  assert.match(client,/co-card next-operations-order-card/);
  assert.match(client,/next-operations-creator-btn/);
  assert.doesNotMatch(client,/oh-toolbar|oh-tabs/);
});
test("new page-specific icons are consistent in regular and loading chrome",()=>{
  assert.match(nav,/href: "\/next\/accounts-orders", icon: "calculator"/);
  assert.match(nav,/href: "\/next\/warehouse-orders", icon: "warehouse"/);
  for (const file of ["components/AppShell.jsx","components/ClassicStableLoadingChrome.jsx"]) {
    assert.match(read(file),/calculator: </);
    assert.match(read(file),/warehouse: </);
  }
  assert.match(styles,/body\.order-handoff-page.*erp-title-chevron-icon svg[^}]+width:15px!important/);
});
test("handoff search and existing mutation contract, no warehouse prices",()=>{
  assert.match(client,/\.classic-app-shell \.main-header \.searchbar input/);
  assert.match(client,/new URLSearchParams\(\{mode,tab:nextTab,q:nextQuery\}\)/);
  assert.match(client,/JSON\.stringify\(\{mode,orderNumber:order\.orderNumber,revision:order\.revision\}\)/);
  const shared=read("components/orders/HandoffOrderDetail.jsx");
  assert.match(read("components/orders/AccountsOrderDetail.jsx"),/mode="accounts"/);
  assert.match(read("components/orders/WarehouseOrderDetail.jsx"),/mode="warehouse"/);
  assert.match(shared, /\{accounts \? <div className=\{layout.grandTotal\}/);
  assert.match(shared, /\{accounts \? <div className="co-item-sub">Unit: \{money\(item.unitPrice\)\}/);
  assert.match(shared, /order.state === "preparing" && permissions\?\.mark_ready === true/);
  assert.match(shared, /className="co-modal-scroll-region"/);
});
