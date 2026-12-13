import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HANDOFF_WORKSPACE_TABS } from "../lib/order-handoff-view.mjs";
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
  for(const shared of ["ConnectedOrderStatusTabs","OrderHandoffCard","OrdersEmptyState","OrdersListLoading","HandoffOrderCreatorPopover"])
    assert.ok(client.includes("<"+shared));
  const card=read("components/orders/OrderHandoffCard.jsx");
  assert.match(card,/co-card next-operations-order-card/);
  assert.match(card,/next-operations-creator-btn/);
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
test("handoff search and mutation contract, both detail pages show recorded prices",()=>{
  assert.match(client,/\.classic-app-shell \.main-header \.searchbar input/);
  assert.match(client,/new URLSearchParams\(\{mode,tab:nextTab,q:nextQuery\}\)/);
  assert.match(client,/JSON\.stringify\(\{mode,orderNumber:order\.orderNumber,revision:order\.revision,\.\.\.\(mode==="warehouse"\?\{quantities:decision\}:\{signature:decision,confirmed:true\}\)\}\)/);
  const shared=read("components/orders/HandoffOrderDetail.jsx");
  assert.match(read("components/orders/AccountsOrderDetail.jsx"),/mode="accounts"/);
  assert.match(read("components/orders/WarehouseOrderDetail.jsx"),/mode="warehouse"/);
  assert.match(shared, /<div className=\{layout.grandTotal\}/);
  assert.match(shared, /<div className="co-item-sub">Unit: \{money\(item.unitPrice\)\}/);
  assert.match(shared, /order.state === "preparing" && permissions\?\.mark_ready === true/);
  assert.match(shared, /className="co-modal-scroll-region"/);
});

test("handoff workspaces have only the named status tabs and use their first tab for the initial server and client load",()=>{
  assert.deepEqual(HANDOFF_WORKSPACE_TABS.accounts.map(({key,label})=>[key,label]),[
    ["pending_accounts","Pending"],["approved","Approved"]
  ]);
  assert.deepEqual(HANDOFF_WORKSPACE_TABS.warehouse.map(({key,label})=>[key,label]),[
    ["preparing","To Prepare"],["ready","Ready"],["collected","Collected"]
  ]);
  const page=read("components/orders/OrderHandoffPage.jsx");
  assert.match(page,/loadHandoffWorkspace\(account, actor, mode, \{ tab: initialTab \}\)/);
  assert.match(page,/<OrderHandoffClient [^\n]+ mode=\{mode\} tabs=\{tabs\} initialTab=\{initialTab\}/);
  assert.match(page,/const tabs = HANDOFF_WORKSPACE_TABS\[tabGroup\];/);
  assert.match(client,/initialTab: defaultTab/);
  assert.match(client,/useState\(defaultTab\)/);
  assert.match(client,/useRef\(JSON.stringify\(\[defaultTab,""\]\)\)/);
  assert.match(client,/<ConnectedOrderStatusTabs tabs=\{tabs\} active=\{tab\}/);
  assert.doesNotMatch(client,/key: "all"|useState\("all"\)|\["all",""\]/);
  // The private exact-order lookup still searches all eligible states, so
  // approved/collected detail, history and exports continue to work.
  for(const mode of ["accounts","warehouse"]){
    assert.match(read(`lib/${mode}-order-details-server.js`),new RegExp(`loadExactHandoffOrder\\(actor, "${mode}", number\\)`));
  }
});
