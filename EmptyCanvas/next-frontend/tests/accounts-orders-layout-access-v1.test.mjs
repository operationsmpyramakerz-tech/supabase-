import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { legacyFeaturePreview } from "../lib/users-center-legacy-permission-preview.mjs";
import { featureModuleForPage } from "../lib/users-center-page-feature-map.mjs";
import { validHistoryNumber } from "../lib/order-history-policy.mjs";
import { enrichHandoffOrderItems, safeHandoffComponentUrl } from "../lib/handoff-order-component-metadata.mjs";

const read = name => readFileSync(new URL("../"+name, import.meta.url), "utf8");
const registry = await import("data:text/javascript;base64,"+Buffer.from(read("lib/feature-permissions-registry.js")).toString("base64"));
const {featureAllowed, FEATURE_DEFINITIONS, ACTIVE_PILOT_FEATURE_KEYS} = registry;
const actions = ["view","view_details","export","history","approve"];
const key = action => "orders.accounts."+action;
const grant = (allowed=true,scope="all") => ({allowed,scope});
const account = (overrides={}) => ({teamMemberId:"verified-member",featureAccess:{mode:"enforced",grants:{...Object.fromEntries(actions.map(a=>[key(a),grant()])),...overrides}}});
const stripped = name => read(name).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
const copy = value => JSON.parse(JSON.stringify(value));
const order = {orderNumber:"185", type:"Request Products", state:"pending_accounts",revision:"a".repeat(32),owner:"Lab A",reason:"Project",items:[{id:"1",name:"Tubing",qty:28,unitPrice:0},{id:"2",name:"Box",qty:14,unitPrice:39}]};
const rows = [{id:"1",order_number:"185",team_member_id:"owner-a",order_type:order.type,product_tag:"Tools",kit_tag:"Lab",product_id:"11",customize_id:"A01"},{id:"2",order_number:"185",team_member_id:"owner-a",order_type:order.type,product_tag:"Addons",product_id:"12",customize_id:"A02"}];

test("Accounts Access exposes exactly five independent actions without inheriting History or Download",()=>{
  assert.equal(featureModuleForPage({pageName:"Accounts Orders"}),"orders.accounts");
  assert.equal(featureModuleForPage({routePath:"/next/accounts-orders"}),"orders.accounts");
  assert.equal(featureModuleForPage({pageName:"Warehouse Orders"}),"orders.warehouse");
  assert.deepEqual(FEATURE_DEFINITIONS.filter(x=>x.module==="orders.accounts").map(x=>x.key),actions.map(key));
  for(const a of actions) assert.ok(ACTIVE_PILOT_FEATURE_KEYS.includes(key(a)));
  for(const a of ["history","export"]) {
    assert.equal(legacyFeaturePreview({isEnabled:true,accessLevel:"admin"},key(a)),false);
    assert.equal(featureAllowed({},key(a)),false);
    assert.equal(featureAllowed({featureAccess:{mode:"enforced",grants:{[key(a)]:grant()}}},key(a)),false);
    assert.equal(featureAllowed(account(),key(a)),true);
    assert.equal(featureAllowed(account({[key("view")]:grant(false)}),key(a)),false);
    assert.equal(featureAllowed(account({[key("view_details")]:grant(false)}),key(a)),false);
  }
  assert.equal(featureAllowed({},key("approve")),true);
  assert.equal(legacyFeaturePreview({isEnabled:true,accessLevel:"view"},key("approve")),false);
  assert.equal(featureAllowed(account({[key("approve")]:grant(false)}),key("approve")),false);
  assert.equal(featureAllowed(account({[key("view_details")]:grant(false)}),key("approve")),false);
  assert.equal(featureAllowed({featureAccess:{mode:"enforced",grants:{[key("approve")]:grant(false)}}},key("approve")),false);
  assert.equal(featureAllowed(account({[key("view")]:grant(true,"own")}),key("history")),false);
  assert.match(read("components/users-center/UsersCenterDialogs.jsx"),/key: "orders.accounts", label: "Accounts Orders", optIn: true/);
});

function handoffFixture(a=account(), allowed=true, edit=true) {
  const calls=[];
  const source=stripped("lib/order-handoff-server.js");
  const f=vm.runInNewContext(source+"\n({handoffGate,loadHandoffWorkspace})",{
    featureAllowed,getDirectAccountGate:async pages=>{calls.push(copy(pages));return {ok:allowed,status:allowed?200:403,account:a,memberId:"verified-member"};},
    rpc:async (_name,args)=>{calls.push(copy(args));return {orders:[copy(order)],canAct:edit,nextCursor:"180"};}
  });
  return {f,calls};
}
test("handoff gate protects approval and detail permission, retains SQL edit semantics and separates Warehouse permission",async()=>{
  const denied=handoffFixture(account({[key("approve")]:grant(false)}));
  await assert.rejects(denied.f.handoffGate("accounts","approve"),{status:403});
  assert.equal((await denied.f.handoffGate("warehouse","mark_ready")).actor,"verified-member");
  const hidden=handoffFixture(account({[key("view")]:grant(false)}));
  await assert.rejects(hidden.f.handoffGate("accounts"),{status:403});
  const noPage=handoffFixture(account(),false);
  await assert.rejects(noPage.f.handoffGate("accounts","history"),{status:403});
  const readOnly=handoffFixture(account(),true,false);
  const result=await readOnly.f.loadHandoffWorkspace(account(),"verified-member","accounts");
  assert.equal(result.canAct,false);
  const noDetails=account({[key("view_details")]:grant(false)});
  const f=handoffFixture(noDetails);
  const redacted=await f.f.loadHandoffWorkspace(noDetails,"verified-member","accounts",{query:"ORD-185"});
  assert.deepEqual(copy(redacted.orders),[{orderNumber:"185",owner:"Lab A",type:"Request Products",state:"pending_accounts"}]);
  assert.equal(redacted.canAct,false);
  assert.equal(f.calls.at(-1).p_query,"");
  await assert.rejects(f.f.handoffGate("accounts","view_details"),{status:403});
});

function snapshotFixture({orders=[order], sourceRows=rows, changed=false, rpcChanged=false}={}) {
  let listReads=0, selects=0, rpcReads=0, rpcArgs, params=[];
  const f=vm.runInNewContext(stripped("lib/accounts-order-details-server.js")+"\n({loadAccountsOrderSnapshot,loadAccountsOrderHistory})",{
    validHistoryNumber, safeHandoffComponentUrl, enrichHandoffOrderItems,
    enrichOrderDetailGrouping: async items => items.map(item => ({ ...item, productUrl: item.productUrl || "https://example.test/catalog/"+item.productId, unitPrice: 999 })),
    process:{env:{}},
    loadHandoffOrders:async(actor,mode,options)=>{assert.equal(actor,"verified-member");assert.equal(mode,"accounts");params.push(copy(options));listReads++;return {orders:copy(changed&&listReads>1?[{...order,revision:"b".repeat(32)}]:orders),canAct:true};},
    select:async(table,query)=>{assert.equal(table,"orders");assert.equal(query.order_number,"eq.185");selects++;return copy(sourceRows);},
    rpc:async(name,args)=>{assert.equal(name,"erp_order_history_read_v1");rpcReads++;rpcArgs=copy(args);return rpcChanged?{changed:true}:{events:[]};}
  });
  return {f,stats:()=>({listReads,selects,rpcReads,rpcArgs,params})};
}
test("exact eligible order lookup never trusts arbitrary IDs, includes persisted grouping tags",async()=>{
  const f=snapshotFixture();
  const snapshot=await f.f.loadAccountsOrderSnapshot("verified-member","185");
  assert.equal(snapshot.order.items[0].productTag,"Tools");
  assert.equal(snapshot.order.items[1].idCode,"A02");
  assert.equal(snapshot.order.items[1].unitPrice,39);
  assert.equal(snapshot.order.items[1].url,"https://example.test/catalog/12");
  assert.equal(f.stats().params[0].cursor,"186");
  const out=snapshotFixture({orders:[{...order,orderNumber:"1850"}]});
  await assert.rejects(out.f.loadAccountsOrderSnapshot("verified-member","185"),{status:404});
  assert.equal(out.stats().selects,0);
  const incomplete=snapshotFixture({sourceRows:[rows[0]]});
  await assert.rejects(incomplete.f.loadAccountsOrderSnapshot("verified-member","185"),{status:409});
  const changed=snapshotFixture({changed:true});
  await assert.rejects(changed.f.loadAccountsOrderSnapshot("verified-member","185"),{status:409});
});
test("history authorizes all persisted owners before identity-guarded RPC; fails closed after change",async()=>{
  const f=snapshotFixture();
  assert.deepEqual(copy(await f.f.loadAccountsOrderHistory("verified-member","185")),{events:[]});
  assert.deepEqual(f.stats().rpcArgs.p_identity,[{id:"1",owner:"owner-a"},{id:"2",owner:"owner-a"}]);
  for(const sourceRows of [[rows[0],{...rows[1],team_member_id:"other"}],[rows[0],{...rows[1],source_proposal_id:"123"}],[rows[0],{...rows[1],team_member_id:""}]]){
    const denied=snapshotFixture({sourceRows});
    await assert.rejects(denied.f.loadAccountsOrderHistory("verified-member","185"),{status:403});
    assert.equal(denied.stats().rpcReads,0);
  }
  const changed=snapshotFixture({rpcChanged:true});
  await assert.rejects(changed.f.loadAccountsOrderHistory("verified-member","185"),{status:409});
});
test("dedicated accounts routes enforce individual permissions, always fixed audience, render only queue snapshot",async()=>{
  const called=[];
  let denied="", exportCalls=0;
  const source=stripped("app/api/orders/accounts/[action]/route.js");
  const route=vm.runInNewContext(source+"\n({GET,POST})",{
    URL,Buffer,Response,process:{env:{}},
    NextResponse:{json:(data,init)=>({data,...init})},
    handoffGate:async(mode,action)=>{assert.equal(mode,"accounts");called.push(action);if(action===denied)throw Object.assign(new Error("Denied"),{status:403});return {account:account(),actor:"verified-member"};},
    accountsOrderPermissions:()=>({view_details:true,export:true,history:true,approve:true}),
    loadAccountsOrderSnapshot:async(actor,n)=>{assert.equal(actor,"verified-member");assert.equal(n,"185");return {order:copy(order)};},
    loadAccountsOrderHistory:async(actor,n)=>{assert.equal(n,"185");return {events:[]};},
    assertAccountsOrderFresh:async()=>{},
    renderAccountsOrderExport:async opts=>{exportCalls++;assert.deepEqual(copy(opts.order),order);return {buffer:Buffer.from("test"),contentType:"application/pdf"};},
    exportDocumentOrigin:()=>"",canDownloadSharedOrderInstructions:()=>false,
    readReviewSignRequest:async()=>({orderNumber:"185",kind:"pdf",orderIds:["arbitrary-untrusted-id"]}),
  });
  const context=action=>({params:Promise.resolve({action})});
  const request={url:"https://example.test/history?number=185&audience=operations"};
  denied="view_details";assert.equal((await route.GET(request,context("details"))).status,403);
  denied="history";assert.equal((await route.GET(request,context("history"))).status,403);
  denied="export";assert.equal((await route.POST(request,context("export"))).status,403);assert.equal(exportCalls,0);
  denied="";assert.equal((await route.GET(request,context("history"))).status,200);
  assert.equal((await route.GET(request,context("details"))).status,200);
  const exported=await route.POST(request,context("export"));
  assert.equal(exported.status,200);
  assert.match(exported.headers.get("content-disposition"),/ORD-185.pdf/);
  assert.equal(exportCalls,1);
  assert.equal((await route.GET(request,context("operations"))).status,404);
});
test("accounts export uses approved quantities, not operations received or supplied IDs",async()=>{
  const src=read("lib/order-export-service.js").split("export async function renderAccountsOrderExport")[1].split("export const __orderExportServiceTest")[0];
  const fn=vm.runInNewContext("async function renderAccountsOrderExport"+src+"\nrenderAccountsOrderExport",{
    buildOrderExportPayload:async(ids,_account,{preparedItems})=>{assert.deepEqual(copy(ids),["1","2"]);assert.deepEqual(copy(preparedItems.map(i=>[i.quantity,i.unitPrice])),[[28,0],[14,39]]);return {items:preparedItems};},
    renderDeliveryPdf:async opts=>opts,renderExcel:async opts=>opts,
  });
  const result=await fn({account:account(),order,kind:"pdf"});
  assert.equal(result.payload.items.reduce((sum,item)=>sum+item.quantity*item.unitPrice,0),546);
});
test("mobile Accounts uses current style toolbar and solid bottom with no component status pill; warehouse modern details are separate",()=>{
  const ui=read("components/orders/HandoffOrderDetail.jsx"), styles=read("public/css/order-handoff-v1.css");
  assert.ok(ui.indexOf('aria-label="Download"')<ui.indexOf('aria-label="Order history"'));
  assert.ok(ui.indexOf('aria-label="Order history"')<ui.indexOf("<OrderSortButton"));
  assert.match(read("components/orders/AccountsOrderDetail.jsx"),/mode="accounts"/);
  assert.match(ui,/audience=\{accounts \? "accounts" : "warehouse"\}/);
  assert.match(ui,/permissions\?\.approve === true/);
  assert.match(ui,/useState\("no-tag"\)/);
  assert.match(ui,/order\.items\.reduce/);
  assert.match(styles,/handoff-detail-dialog \{\s*border-radius: 28px 28px 0 0 !important;/);
  assert.match(styles,/handoff-detail-overlay \{\s*padding-bottom: 0 !important;/);
  assert.match(read("components/orders/OrderHandoffClient.jsx"),/selected && mode==="warehouse" && canOpen \? <WarehouseOrderDetail/);
});
