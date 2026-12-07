import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = name => readFileSync(new URL("../"+name, import.meta.url), "utf8");
const copy = value => JSON.parse(JSON.stringify(value));
const exactOrder = {orderNumber:"185", state:"pending_accounts", items:[{id:"e",qty:1}]};
function makeServer(handler) {
  const calls=[];
  const code=read("lib/order-handoff-server.js").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
  const server=vm.runInNewContext(code+"\n({loadExactHandoffOrder,loadHandoffOrders})",{
    rpc: async(name,args,options)=>{calls.push({name,args:copy(args),profile:options.profileName});return handler(name,args);}
  });
  return {server,calls};
}
test("exact order read calls only the targeted RPC; missing and wrong numbers are handled safely",async()=>{
  const fixture=makeServer(async()=>({orders:[exactOrder],canAct:true}));
  assert.deepEqual(copy(await fixture.server.loadExactHandoffOrder("member","accounts","185")),{orders:[exactOrder],canAct:true});
  assert.deepEqual(fixture.calls,[{name:"erp_order_handoff_exact_v1",args:{p_member:"member",p_mode:"accounts",p_number:"185"},profile:"orders.handoff.exact"}]);
  const absent=makeServer(async()=>({orders:[],canAct:false}));
  assert.deepEqual(copy(await absent.server.loadExactHandoffOrder("member","warehouse","185")),{orders:[],canAct:false});
  assert.equal(absent.calls.length,1);
  for(const orders of [[{...exactOrder,orderNumber:"1850"}],[exactOrder,exactOrder],null]){
    const invalid=makeServer(async()=>({orders}));
    await assert.rejects(invalid.server.loadExactHandoffOrder("member","accounts","185"),{status:503});
    assert.equal(invalid.calls.length,1);
  }
  for(const number of ["abc","0001","0","10000000000","1;DROP TABLE orders"]){
    await assert.rejects(fixture.server.loadExactHandoffOrder("member","accounts",number),{status:400});
  }
  assert.equal(fixture.calls.length,1);
});
test("fallback is limited to an absent migration, not permissions, timeout or unexpected errors",async()=>{
  const fallback=makeServer(async(name)=>{
    if(name==="erp_order_handoff_exact_v1")throw Object.assign(new Error("not deployed"),{status:404,details:{code:"PGRST202"}});
    return {orders:[exactOrder],canAct:true};
  });
  await fallback.server.loadExactHandoffOrder("member","accounts","185");
  assert.deepEqual(fallback.calls.map(call=>call.name),["erp_order_handoff_exact_v1","erp_order_handoff_list_v1"]);
  assert.deepEqual(fallback.calls[1].args,{p_member:"member",p_mode:"accounts",p_tab:"all",p_query:"ORD-185",p_cursor:186});
  for(const failure of [{status:403,details:{code:"42501"}},{status:504},{status:404,details:{code:"PGRST116"}},{status:500}]){
    const denied=makeServer(async()=>{throw Object.assign(new Error("request failed"),failure);});
    await assert.rejects(denied.server.loadExactHandoffOrder("member","warehouse","185"),{status:failure.status});
    assert.equal(denied.calls.length,1);
  }
});
test("stable sheet opens before network response; loading contains no costs, links or decision controls",()=>{
  const client=read("components/orders/OrderHandoffClient.jsx");
  const modal=read("components/orders/HandoffOrderDetail.jsx");
  const open=client.split("const openOrder = async order => {")[1].split("const changeTab")[0];
  const placeholder = open.indexOf("setSelected({orderNumber:order.orderNumber,type:order.type,revision:order.revision,items:[]})");
  assert.ok(placeholder >= 0 && placeholder < open.indexOf("await fetch("));
  assert.match(open,/signal:controller.signal/);
  assert.match(open,/if\(version!==detailVersion.current\) return/);
  assert.match(open,/data.permissions\?\.view_details!==true/);
  assert.match(open,/String\(data.order\?\.orderNumber\)!==String\(order.orderNumber\)/);
  assert.match(client,/function cancelDetails\(\)[\s\S]*?detailRequest.current\?\.abort\(\)[\s\S]*?setSelected\(null\)/);
  assert.match(client,/selected && mode==="accounts" && canOpen \? <AccountsOrderDetail key=\{selected.orderNumber\}.*loading=\{opening!==null\}/);
  assert.match(client,/selected && mode==="warehouse" && canOpen \? <WarehouseOrderDetail key=\{selected.orderNumber\}.*loading=\{opening!==null\}/);
  assert.match(modal,/aria-busy=\{loadingContent \|\| undefined\}/);
  assert.match(modal,/<div className="co-modal-scroll-region">\s*\{loadingContent \? <HandoffLoadingBody\/> : <>/);
  const skeleton=modal.split("function HandoffLoadingBody()")[1].split("export default function")[0];
  assert.doesNotMatch(skeleton,/money\(|unitPrice|Grand Total|Approve|Mark as Ready|href=|<button/);
  assert.match(modal,/const canDecide = !loading && canAct/);
  assert.match(modal,/const canHistory = !loading &&/);
  assert.match(modal,/const canExport = !loading &&/);
});
