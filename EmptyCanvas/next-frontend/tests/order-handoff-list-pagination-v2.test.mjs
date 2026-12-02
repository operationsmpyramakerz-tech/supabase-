import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
const read = name => readFileSync(new URL("../"+name,import.meta.url),"utf8");
const copy = x => JSON.parse(JSON.stringify(x));
function fixture(rpcHandler, allowed = ["view","view_details","approve","mark_ready"]) {
  const calls=[];
  const code=read("lib/order-handoff-server.js").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
  const f=vm.runInNewContext(code+"\n({loadHandoffWorkspace,loadExactHandoffOrder})",{
    featureAllowed:(_,key)=>allowed.includes(key.split(".").at(-1)),
    rpc:async(name,args)=>{calls.push({name,args:copy(args)});return rpcHandler(name,args);}
  });
  return {f,calls};
}
const order = {orderNumber:"180",owner:"Lab",type:"Request Products",state:"collected",reason:"Private",items:[{id:"1",name:"Private component",unitPrice:100}]};
test("both workspace lists use the new cursor RPC, while details remain exact",async()=>{
  for(const mode of ["accounts","warehouse"]){
    const {f,calls}=fixture((name)=>name==="erp_order_handoff_exact_v1"?{orders:[order],canAct:true}:{orders:[order],nextCursor:151,canAct:true});
    const page=await f.loadHandoffWorkspace({},"member",mode,{tab:mode==="accounts"?"approved":"collected"});
    assert.equal(page.nextCursor,151);
    assert.equal(calls[0].name,"erp_order_handoff_page_v2");
    assert.equal(calls[0].args.p_cursor,null);
    const older=await f.loadHandoffWorkspace({},"member",mode,{cursor:200});
    assert.equal(older.nextCursor,151);
    assert.equal(calls[1].args.p_cursor,200);
    if(mode==="warehouse") assert.equal(Object.hasOwn(page.orders[0].items[0],"unitPrice"),false);
    await f.loadExactHandoffOrder("member",mode,180);
    assert.equal(calls[2].name,"erp_order_handoff_exact_v1");
  }
});
test("empty and sparse candidate windows preserve continuation; only three empty windows are read in one request",async()=>{
  const {f,calls}=fixture((_,args)=>{
    if(args.p_cursor===120)return {orders:[{...order,orderNumber:"118"}],nextCursor:90,canAct:true};
    return {orders:[],nextCursor:args.p_cursor===null?150:args.p_cursor-30,canAct:true};
  });
  const page=await f.loadHandoffWorkspace({},"member","warehouse",{tab:"collected"});
  assert.equal(page.orders[0].orderNumber,"118");
  assert.equal(page.nextCursor,90);
  assert.deepEqual(calls.map(c=>c.args.p_cursor),[null,150,120]);
  const empty=fixture((_,args)=>({orders:[],nextCursor:(args.p_cursor??200)-30,canAct:false}));
  const result=await empty.f.loadHandoffWorkspace({},"member","accounts");
  assert.deepEqual(copy(result.orders),[]);
  assert.equal(result.nextCursor,110);
  assert.equal(empty.calls.length,3);
});
test("view-only search is redacted, page rights and nonadvancing cursors fail closed; fallback only for missing RPC",async()=>{
  const limited=fixture((_,args)=>args.p_cursor===null?{orders:[order],nextCursor:150,canAct:true}:{orders:[{...order,orderNumber:"140",owner:"Match"}],nextCursor:null,canAct:true},["view"]);
  const result=await limited.f.loadHandoffWorkspace({},"member","accounts",{query:"Match"});
  assert.deepEqual(copy(result.orders),[{orderNumber:"140",owner:"Match",type:"Request Products",state:"collected"}]);
  assert.equal(result.canAct,false);
  assert.ok(limited.calls.every(c=>c.args.p_query===""));
  const denied=fixture(()=>{throw new Error("unexpected");},[]);
  await assert.rejects(denied.f.loadHandoffWorkspace({},"member","accounts"),{status:403});
  assert.equal(denied.calls.length,0);
  const stuck=fixture(()=>({orders:[order],nextCursor:100,canAct:true}));
  await assert.rejects(stuck.f.loadHandoffWorkspace({},"member","warehouse",{cursor:100}),{status:503});
  const absent=fixture(name=>{if(name==="erp_order_handoff_page_v2")throw Object.assign(new Error("missing"),{status:404,details:{code:"PGRST202"}});return {orders:[order],nextCursor:null,canAct:true};});
  await absent.f.loadHandoffWorkspace({},"member","accounts");
  assert.deepEqual(absent.calls.map(c=>c.name),["erp_order_handoff_page_v2","erp_order_handoff_list_v1"]);
  for(const error of [{status:403,details:{code:"42501"}},{status:504},{status:404,details:{code:"PGRST116"}}]){
    const failure=fixture(()=>{throw Object.assign(new Error("failure"),error);});
    await assert.rejects(failure.f.loadHandoffWorkspace({},"member","accounts"),{status:error.status});
    assert.equal(failure.calls.length,1);
  }
});
test("load-more is the Operations shared button, keeps existing cards on retry and follows only the active filter",()=>{
  const client=read("components/orders/OrderHandoffClient.jsx");
  assert.match(client,/const hasMore=next!=null && displayedFilter===currentFilter/);
  assert.match(client,/listPending\.current \|\| displayedFilter!==filter/);
  assert.match(client,/new Map\(\[\.\.\.old,\.\.\.data\.orders\]\.map\(order=>\[String\(order\.orderNumber\),order\]\)\)/);
  assert.match(client,/if\(append && e.status!==401 && e.status!==403\) setPaginationError/);
  assert.match(client,/!displayedOrders.length && !loading && !error && !hasMore \? <OrdersEmptyState/);
  assert.match(client,/\{hasMore \? <div className="orders-workspace-load-more">\s*<button type="button" className="ro-action-btn ro-action-btn--light" disabled=\{loading\} onClick=\{\(\)=>refresh\(\{cursor:next,append:true\}\)\}/);
});
