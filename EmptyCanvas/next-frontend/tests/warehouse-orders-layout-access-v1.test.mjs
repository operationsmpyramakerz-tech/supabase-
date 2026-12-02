import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { legacyFeaturePreview } from "../lib/users-center-legacy-permission-preview.mjs";
import { featureModuleForPage } from "../lib/users-center-page-feature-map.mjs";
import { validHistoryNumber } from "../lib/order-history-policy.mjs";
import { enrichHandoffOrderItems, safeHandoffComponentUrl } from "../lib/handoff-order-component-metadata.mjs";
import { warehouseExportColumns, WAREHOUSE_EXPORT_COLUMN_OPTIONS } from "../lib/warehouse-order-export-policy.mjs";
const read = path => readFileSync(new URL("../"+path, import.meta.url), "utf8");
const stripped = path => read(path).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
const copy = x => JSON.parse(JSON.stringify(x));
const {featureAllowed, FEATURE_DEFINITIONS, ACTIVE_PILOT_FEATURE_KEYS} = await import("data:text/javascript;base64,"+Buffer.from(read("lib/feature-permissions-registry.js")).toString("base64"));
const keys=["view","view_details","export","history","mark_ready"];
const key = a => "orders.warehouse."+a;
const grant = (allowed=true,scope="all")=>({allowed,scope});
const account = overrides => ({teamMemberId:"member",featureAccess:{mode:"enforced",grants:{...Object.fromEntries(keys.map(a=>[key(a),grant()])),...overrides}}});
const order = {orderNumber:"181",owner:"Lab",type:"Request Products",state:"preparing",revision:"a".repeat(32),reason:"Project",items:[{id:"1",name:"Screw",qty:48,unitPrice:89,total:4272,url:"https://example.test"},{id:"2",name:"Cap",qty:48,unitPrice:19}],grandTotal:5184};
const rows = [{id:"1",team_member_id:"owner",order_type:order.type,product_tag:"Tools",product_id:"11",customize_id:"A01",unit_price:89},{id:"2",team_member_id:"owner",order_type:order.type,product_tag:"Addons",product_id:"12",customize_id:"A02",unit_price:19}];
const makeServer=(a=account(),allowed=true,edit=true)=> {
  const calls=[];
  const f=vm.runInNewContext(stripped("lib/order-handoff-server.js")+"\n({handoffGate,loadHandoffWorkspace,warehouseOrderProjection,warehouseOrderPermissions})",{
    featureAllowed,getDirectAccountGate:async pages=>{calls.push(copy(pages));return {ok:allowed, status:403, account:a,memberId:"member"};},
    rpc:async(_,args)=>{calls.push(copy(args));return {orders:[copy(order)],canAct:edit,nextCursor:"180"};}
  });
  return {f,calls};
};
test("Warehouse has five explicit scoped features; new capabilities do not inherit or confer Accounts access",()=>{
  assert.equal(featureModuleForPage({pageName:"Warehouse Orders"}),"orders.warehouse");
  assert.equal(featureModuleForPage({routePath:"/next/warehouse-orders"}),"orders.warehouse");
  assert.deepEqual(FEATURE_DEFINITIONS.filter(x=>x.module==="orders.warehouse").map(x=>x.key),keys.map(key));
  for(const a of keys) assert.ok(ACTIVE_PILOT_FEATURE_KEYS.includes(key(a)));
  for(const a of ["history","export"]) {
    assert.equal(legacyFeaturePreview({isEnabled:true,accessLevel:"edit"},key(a)),false);
    assert.equal(featureAllowed({},key(a)),false);
    assert.equal(featureAllowed({featureAccess:{mode:"enforced",grants:{[key(a)]:grant()}}},key(a)),false);
    assert.equal(featureAllowed(account(),key(a)),true);
    assert.equal(featureAllowed(account({[key("view")]:grant(false)}),key(a)),false);
    assert.equal(featureAllowed(account({[key("view_details")]:grant(false)}),key(a)),false);
    assert.equal(featureAllowed(account({[key("view")]:grant(true,"own")}),key(a)),false);
  }
  assert.equal(featureAllowed({},key("mark_ready")),true);
  assert.equal(legacyFeaturePreview({isEnabled:true,accessLevel:"view"},key("mark_ready")),false);
  assert.equal(featureAllowed(account({[key("view_details")]:grant(false)}),key("mark_ready")),false);
  assert.equal(featureAllowed(account({[key("mark_ready")]:grant(false)}),key("mark_ready")),false);
  assert.equal(featureAllowed({featureAccess:{mode:"enforced",grants:{[key("mark_ready")]:grant(false)}}},key("mark_ready")),false);
  assert.equal(featureAllowed(account(),"orders.accounts.export"),false);
  assert.match(read("components/users-center/UsersCenterDialogs.jsx"),/key: "orders.warehouse", label: "Warehouse Orders", optIn: true/);
  assert.match(read("components/AppShell.jsx"),/featureAllowed\(account, "orders.warehouse.view"\)/);
});
test("Warehouse list and detail gates retain SQL edit rights; view-only sees no reason, rows or price",async()=>{
  const denied=makeServer(account({[key("view")]:grant(false)}));
  await assert.rejects(denied.f.handoffGate("warehouse"),{status:403});
  for(const a of ["history","export","mark_ready"]) {
    const f=makeServer(account({[key(a)]:grant(false)}));
    await assert.rejects(f.f.handoffGate("warehouse",a),{status:403});
  }
  await assert.rejects(makeServer(account(),false).f.handoffGate("warehouse","view_details"),{status:403});
  const readOnly=makeServer(account(),true,false);
  assert.equal((await readOnly.f.loadHandoffWorkspace(account(),"member","warehouse")).canAct,false);
  const limited=account({[key("view_details")]:grant(false)});
  const l=makeServer(limited);
  const result=await l.f.loadHandoffWorkspace(limited,"member","warehouse",{query:"ORD-181"});
  assert.deepEqual(copy(result.orders),[{orderNumber:"181",owner:"Lab",type:"Request Products",state:"preparing"}]);
  assert.equal(result.canAct,false);
  assert.equal(l.calls.at(-1).p_query,"");
  const full=await makeServer().f.loadHandoffWorkspace(account(),"member","warehouse");
  assert.equal(full.canAct,true);
  assert.equal(full.orders[0].items[0].qty,48);
  assert.doesNotMatch(JSON.stringify(full.orders),/unitPrice|grandTotal|"total":/);
  assert.match(read("app/api/orders/handoff/route.js"),/handoffGate\(mode, mode === "warehouse" \? "mark_ready" : "approve"\)/);
});
function snapshotFixture({orders=[order],sourceRows=rows,changed=false,historyChanged=false}={}) {
  let reads=0,selects=0,historyCalls=0;
  const f=vm.runInNewContext(stripped("lib/warehouse-order-details-server.js")+"\n({loadWarehouseOrderSnapshot,loadWarehouseOrderHistory})",{
    validHistoryNumber, safeHandoffComponentUrl, enrichHandoffOrderItems,
    enrichOrderDetailGrouping: async items => items.map(item => ({ ...item, productUrl: item.productUrl || "https://example.test/catalog/"+item.productId, unitPrice: 999 })),
    process:{env:{}},warehouseOrderProjection:makeServer().f.warehouseOrderProjection,
    loadExactHandoffOrder:async(actor,mode,number)=>{assert.equal(actor,"member");assert.equal(mode,"warehouse");assert.equal(number,"181");reads++;return {orders:copy(changed&&reads>1?[{...order,state:"ready"}]:orders),canAct:true};},
    select:async(table,q)=>{assert.equal(table,"orders");assert.equal(q.order_number,"eq.181");selects++;return copy(sourceRows);},
    rpc:async(name,args)=>{assert.equal(name,"erp_order_history_read_v1");assert.deepEqual(copy(args.p_identity),[{id:"1",owner:"owner"},{id:"2",owner:"owner"}]);historyCalls++;return historyChanged?{changed:true}:{events:[{id:"a",action:"accounts_approved",actor:"Example",at:"2026-12-02T08:00:00Z",unitPrice:89}],truncated:false};}
  });
  return {f,stats:()=>({reads,selects,historyCalls})};
}
test("Warehouse exact snapshot admits only eligible states, maps grouping and rejects incomplete or changed orders",async()=>{
  for(const state of ["preparing","ready","collected"]) {
    const f=snapshotFixture({orders:[{...order,state}]});
    const snapshot=await f.f.loadWarehouseOrderSnapshot("member","181");
    assert.equal(snapshot.order.state,state);
    assert.equal(snapshot.order.items[0].productTag,"Tools");
    assert.equal(snapshot.order.items[0].idCode,"A01");
    assert.equal(snapshot.order.items[1].url,"https://example.test/catalog/12");
    assert.doesNotMatch(JSON.stringify(snapshot.order),/unitPrice|unit_price|grandTotal/);
  }
  for(const bad of [{...order,state:"pending_accounts"},{...order,orderNumber:"1810"}]) {
    const f=snapshotFixture({orders:[bad]});
    await assert.rejects(f.f.loadWarehouseOrderSnapshot("member","181"),{status:404});
    assert.equal(f.stats().selects,0);
  }
  await assert.rejects(snapshotFixture({sourceRows:[rows[0]]}).f.loadWarehouseOrderSnapshot("member","181"),{status:409});
  await assert.rejects(snapshotFixture({changed:true}).f.loadWarehouseOrderSnapshot("member","181"),{status:409});
});
test("History matches all persisted row identities, rejects proposal/mixed identity, returns only audit fields",async()=>{
  const history=await snapshotFixture().f.loadWarehouseOrderHistory("member","181");
  assert.equal(history.events[0].actor,"Example");
  assert.doesNotMatch(JSON.stringify(history),/unitPrice/);
  for(const row of [{...rows[0],team_member_id:"other"},{...rows[0],source_proposal_id:"p"},{...rows[0],order_type:"Request Maintenance"}]) {
    const f=snapshotFixture({sourceRows:[row,rows[1]]});
    await assert.rejects(f.f.loadWarehouseOrderHistory("member","181"),{status:403});
    assert.equal(f.stats().historyCalls,0);
  }
  await assert.rejects(snapshotFixture({historyChanged:true}).f.loadWarehouseOrderHistory("member","181"),{status:409});
});
test("Export explicitly filters financial columns, including empty or malicious requests",()=>{
  assert.deepEqual(warehouseExportColumns(["total","unit"]),["idCode","component","qty"]);
  assert.deepEqual(warehouseExportColumns(null),["idCode","component","qty"]);
  assert.deepEqual(warehouseExportColumns(["qty","unit","qty","total"]),["component","qty"]);
  assert.deepEqual(WAREHOUSE_EXPORT_COLUMN_OPTIONS.map(([key])=>key),["idCode","component","qty","reason","link"]);
});
test("Warehouse dedicated endpoint gates each operation and uses non-financial columns even with malicious input",async()=>{
  let denied="history",body={orderNumber:"181",kind:"pdf",columns:["unit","total"],showGrandTotal:true,orderIds:["evil"]},calls=0;
  const safeOrder=copy(makeServer().f.warehouseOrderProjection(order));
  const route=vm.runInNewContext(stripped("app/api/orders/warehouse/[action]/route.js")+"\n({GET,POST})",{
    NextResponse:{json:(payload,opts)=>new Response(JSON.stringify(payload),opts)},Response,URL,Buffer,process:{env:{}},
    handoffGate:async(mode,action)=>{assert.equal(mode,"warehouse");if(denied===action){const e=Error("denied");e.status=403;throw e;}return {account:account(),actor:"member"};},
    warehouseOrderPermissions:()=>({view:true,view_details:true}),
    loadWarehouseOrderSnapshot:async(actor,number,options)=>{assert.equal(actor,"member");assert.equal(number,"181");return {order:options?.includeFinancialDetails ? {...safeOrder,items:safeOrder.items.map((item,i)=>({...item,unitPrice:i===0?0.25:0}))}:safeOrder};},
    loadWarehouseOrderHistory:async()=>({events:[]}),assertWarehouseOrderFresh:async()=>{},
    renderAccountsOrderExport:async opts=>{calls++;assert.deepEqual(copy(opts.order),safeOrder);assert.deepEqual(copy(opts.columns),["idCode","component","qty"]);assert.equal(opts.showGrandTotal,false);assert.equal(opts.hideFinancialSummary,true);return {buffer:Buffer.from("test"),contentType:"application/pdf"};},
    warehouseExportColumns,exportDocumentOrigin:()=>"",canDownloadSharedOrderInstructions:()=>false,readReviewSignRequest:async()=>body,
  });
  const context=action=>({params:Promise.resolve({action})});
  const request={url:"https://example.test/history?number=181&audience=accounts"};
  assert.equal((await route.GET(request,context("history"))).status,403);
  denied="view_details";assert.equal((await route.GET(request,context("details"))).status,403);
  denied="export";assert.equal((await route.POST(request,context("export"))).status,403);assert.equal(calls,0);
  denied="";assert.equal((await route.GET(request,context("history"))).status,200);
  const detail=await route.GET(request,context("details"));assert.equal(detail.status,200);assert.deepEqual((await detail.json()).order.items.map(item=>item.unitPrice),[0.25,0]);
  const exported=await route.POST(request,context("export"));assert.equal(exported.status,200);assert.match(exported.headers.get("content-disposition"),/ORD-181.pdf/);assert.equal(calls,1);
  body={...body,instruction:{title:"notes"}};assert.equal((await route.POST(request,context("export"))).status,403);assert.equal(calls,1);
  assert.equal((await route.GET(request,context("accounts"))).status,404);
});
test("Warehouse shares modern icon toolbar and opaque sheet, hides redundant row and shows recorded costs, readiness only on preparing",()=>{
  const ui=read("components/orders/HandoffOrderDetail.jsx"),client=read("components/orders/OrderHandoffClient.jsx"),styles=read("public/css/order-handoff-v1.css");
  assert.match(ui,/layout.operationsOverlay/);
  assert.match(ui,/next-operations-order-modal.*layout.redesign/);
  assert.ok(ui.indexOf('aria-label="Download"')<ui.indexOf('aria-label="Order history"'));
  assert.ok(ui.indexOf('aria-label="Order history"')<ui.indexOf("<OrderSortButton"));
  assert.match(read("components/orders/WarehouseOrderDetail.jsx"),/mode="warehouse"/);
  assert.match(ui,/audience=\{accounts \? "accounts" : "warehouse"\}/);
  assert.match(ui,/permissions\?\.mark_ready === true/);
  assert.match(ui,/order.state === "preparing"/);
  assert.doesNotMatch(ui,/oh-accounts-context/);
  assert.match(ui,/<div className="co-item-sub">Unit:/);
  assert.match(ui,/<div className=\{layout.grandTotal\}/);
  assert.match(styles,/handoff-detail-dialog \.oh-primary \{[^}]+background: #15803d;/);
  assert.match(client,/selected && mode==="warehouse" && canOpen \? <WarehouseOrderDetail/);
  assert.match(client,/const canOpen = permissions.view_details === true/);
  assert.match(read("components/orders/OrderHistoryTimeline.jsx"),/audience === "warehouse" \? "\/next\/api\/orders\/warehouse\/history"/);
});

test("explicit financial details read exact authorized stored prices for old delivered orders; default export snapshot stays nonfinancial",async()=>{
  const fixture=snapshotFixture({orders:[{...order,state:"collected"}],
    sourceRows:[{...rows[0],unit_price:"0.25"},{...rows[1],unit_price:0}]});
  const snapshot=await fixture.f.loadWarehouseOrderSnapshot("member","181",{includeFinancialDetails:true});
  assert.deepEqual(copy(snapshot.order.items.map(item=>item.unitPrice)),[0.25,0]);
  assert.equal(snapshot.order.items.reduce((sum,item)=>sum+item.qty*item.unitPrice,0),12);
  assert.equal(snapshot.order.items[0].url,"https://example.test/");
  const exportSnapshot=await fixture.f.loadWarehouseOrderSnapshot("member","181");
  assert.doesNotMatch(JSON.stringify(exportSnapshot.order),/unitPrice|grandTotal/);
  await assert.rejects(snapshotFixture({sourceRows:[rows[0]]}).f.loadWarehouseOrderSnapshot("member","181",{includeFinancialDetails:true}),{status:409});
});
