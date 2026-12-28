import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const strip = source => source.replace(/^import[\s\S]*?;\r?\n/gm, "").replace(/^export\s+/gm, "");
const registry = await import("data:text/javascript;base64," + Buffer.from(read("lib/feature-permissions-registry.js")).toString("base64"));
const auth = vm.runInNewContext(strip(read("lib/order-action-auth.js")) + "\n({ directPageAccessLevel, directPageMutationAccess });", { isTrustedLegacyAdmin: () => false });
const featureGate = vm.runInNewContext(strip(read("lib/feature-permissions-server.js")) + "\nfeatureGate;", { featureAllowed: registry.featureAllowed });
const grant = (allowed = true, scope = "all") => ({allowed, scope});
function account(level = "view", grants = {}) {
  return {id:"member-1",name:"Test user",pageAccess:{pages:[{pageName:"Expenses",isEnabled:true,accessLevel:level}]},
    featureAccess:{mode:"enforced",grants:{"expenses.view":grant(),"expenses.cash_out":grant(),"expenses.cash_in":grant(),"expenses.settle":grant(),...grants}}};
}
async function invoke(action, acc, opts = {}) {
  const calls = [];
  const fn = key => async (actor, payload) => { calls.push([key, actor.id, payload]); return {success:true}; };
  const post = vm.runInNewContext(strip(read("app/api/expenses/mutations-direct/route.js")) + "\nPOST;", {
    NextResponse:{json:(body, init) => ({body,status:init.status || 200,headers:init.headers})},
    after:()=>{}, dispatchQueuedNotifications:()=>{}, console,
    getDirectAccountGate:async pages => opts.authFailure || {ok:true,account:acc},
    ...auth, featureGate, featureAllowed:registry.featureAllowed,
    createExpenseCashIn:fn("cash-in"),createExpenseCashOut:fn("cash-out"),settleExpenseAccount:fn("settle"),
    assertExpenseRecordAccess:async()=>{ calls.push(["record-access"]); if(opts.scopeDenied) throw Object.assign(new Error("Scope denied"),{status:403}); },
    verifyPageAdminPasswordDirect:async()=>{calls.push(["password"]);return false;},
    updateExpenseForAdmin:async()=>{calls.push(["admin-update"]);return {success:true};},
    deleteExpenseForAdmin:async()=>{calls.push(["admin-delete"]);return {success:true};},
  });
  const result = await post(new Request("https://test.invalid/api/expenses/mutations-direct",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,payload:{amount:20,memberId:"forged-other"},expenseId:"other",adminPassword:"bad"})}));
  return {...result,calls};
}
test("explicit own Cash Out and Cash In permissions work with enabled View-level Expenses page",async()=>{
  for(const action of ["cash-out","cash-in"]){
    const r=await invoke(action,account());
    assert.equal(r.status,200);assert.equal(r.calls.length,1);assert.equal(r.calls[0][0],action);assert.equal(r.calls[0][1],"member-1");
  }
});
test("cash entry does not inherit another action or wrongly scoped grant",async()=>{
  for(const grants of [{"expenses.cash_out":grant(false)},{"expenses.cash_out":grant(true,"team")},{"expenses.view":grant(false)}]){
    for(const level of ["view","edit"]){
      const r=await invoke("cash-out",account(level,grants));assert.equal(r.status,403);assert.equal(r.calls.length,0);
    }
  }
  const missing=account();delete missing.featureAccess.grants["expenses.cash_out"];const r=await invoke("cash-out",missing);assert.equal(r.status,403);assert.equal(r.calls.length,0);
});
test("legacy and un-migrated users still need legacy Edit access",async()=>{
  for(const state of [{mode:"legacy"},{mode:"enforced",grants:{}}]){
    const view=account();view.featureAccess=state;
    const denied=await invoke("cash-out",view);assert.equal(denied.status,403);assert.equal(denied.calls.length,0);
    const edit=account("edit");edit.featureAccess=state;assert.equal((await invoke("cash-out",edit)).status,200);
  }
});
test("authentication, unavailable context and disabled page remain fail closed",async()=>{
  for(const status of [401,403,503]){
    const r=await invoke("cash-out",account(),{authFailure:{ok:false,status,error:"Denied"}});assert.equal(r.status,status);assert.equal(r.calls.length,0);
  }
  const noPage=account();noPage.pageAccess.pages[0].isEnabled=false;
  const denied=await invoke("cash-out",noPage);assert.equal(denied.status,403);assert.equal(denied.calls.length,0);
  const unknown=account();delete unknown.pageAccess;const unavailable=await invoke("cash-out",unknown);assert.equal(unavailable.status,503);assert.equal(unavailable.calls.length,0);
});
test("explicit own settlement permission works with enabled View-level Expenses page",async()=>{
  for(const level of ["view","edit"]){
    const r=await invoke("settle",account(level));
    assert.equal(r.status,200);assert.equal(r.calls.length,1);assert.equal(r.calls[0][0],"settle");assert.equal(r.calls[0][1],"member-1");
  }
});
test("settlement requires its specific grant and view, not cash entry grants",async()=>{
  for(const grants of [{"expenses.settle":grant(false)},{"expenses.settle":grant(true,"team")},{"expenses.view":grant(false)}]){
    for(const level of ["view","edit"]){
      const r=await invoke("settle",account(level,grants));assert.equal(r.status,403);assert.equal(r.calls.length,0);
    }
  }
  const missing=account();delete missing.featureAccess.grants["expenses.settle"];
  const r=await invoke("settle",missing);assert.equal(r.status,403);assert.equal(r.calls.length,0);
  const onlySettle=account("view",{"expenses.cash_in":grant(false),"expenses.cash_out":grant(false)});
  assert.equal((await invoke("settle",onlySettle)).status,200);
  for(const action of ["cash-in","cash-out"]) assert.equal((await invoke(action,onlySettle)).status,403);
});
test("settlement does not bypass authentication, disabled pages or legacy Edit",async()=>{
  for(const access of [{mode:"legacy"},{mode:"enforced",grants:{}}]){
    const view=account();view.featureAccess=access;
    const denied=await invoke("settle",view);assert.equal(denied.status,403);assert.equal(denied.calls.length,0);
    const edit=account("edit");edit.featureAccess=access;assert.equal((await invoke("settle",edit)).status,200);
  }
  const disabled=account();disabled.pageAccess.pages[0].isEnabled=false;
  const unknown=account();delete unknown.pageAccess;
  for(const [acc,status,opts] of [[disabled,403,{}],[unknown,503,{}],[account(),401,{authFailure:{ok:false,status:401,error:"Denied"}}]]){
    const r=await invoke("settle",acc,opts);assert.equal(r.status,status);assert.equal(r.calls.length,0);
  }
});
test("administrator action rules are unchanged",async()=>{
  const admin=account("view",{"expenses.users.view":grant(),"expenses.users.edit":grant(),"expenses.users.delete":grant()});
  admin.pageAccess.pages=[{pageName:"Expenses Users",isEnabled:true,accessLevel:"view"}];
  const deleteView=await invoke("admin-delete",admin);assert.equal(deleteView.status,403);assert.equal(deleteView.calls.length,0);
  const editDenied=await invoke("admin-update",admin,{scopeDenied:true});assert.equal(editDenied.status,403);assert.deepEqual(editDenied.calls,[["record-access"]]);
  admin.pageAccess.pages[0].accessLevel="edit";
  const deletePassword=await invoke("admin-delete",admin);assert.equal(deletePassword.status,401);assert.deepEqual(deletePassword.calls,[["record-access"],["password"]]);
});
test("personal cash-out writes are still bound to session member and verified order links",()=>{
  const data=read("lib/expenses-data.js");
  const cashOut=data.slice(data.indexOf("export async function createExpenseCashOut("),data.indexOf("export async function settleExpenseAccount("));
  assert.match(cashOut,/resolveExpenseMember\(account\)/);
  assert.match(cashOut,/assertExpenseOrderReferences\(account, payload\)/);
  assert.match(cashOut,/expenseBaseRowForMember\(member,/);
  assert.doesNotMatch(cashOut,/payload\.(memberId|userId|teamMemberId)/);
});

test("settlement uses the authenticated owner's balance and retains receipt requirements",async()=>{
  const code=read("lib/expenses-data.js");
  const settlement=code.slice(code.indexOf("export async function settleExpenseAccount("),code.indexOf("export async function updateExpenseForAdmin(")).replace("export ","");
  const writes=[];
  const fn=vm.runInNewContext(settlement+"\nsettleExpenseAccount;",{
    text:v=>String(v??"").trim(), expenseFundsTypeKey:v=>String(v).toLowerCase().replace(/[^a-z0-9]+/g,""),
    resolveExpenseMember:async acc=>({id:acc.id,name:"Test owner"}),
    expenseError:(message,status)=>Object.assign(new Error(message),{status}),
    selectCurrentExpenseRows:async member=>{assert.equal(member.id,"member-1");return [{cash_in:100,cash_out:20}]},
    valueFor:(row,keys)=>row[keys[0]],number:v=>Number(v)||0,
    buildExpenseScreenshotText:async ({screenshots})=>screenshots?.length?"verified-image":"",
    expensesTable:()=>"expenses",expenseBaseRowForMember:(member,extra)=>({user_id:member.id,...extra}),
    insert:async (_table,row)=>{writes.push(row)},invalidateExpenseDataCaches:()=>{},
  });
  const acc={id:"member-1"};
  const payload={date:"2026-12-28",settledBy:"Test payer",memberId:"other"};
  await assert.rejects(()=>fn(acc,{...payload,fundsType:"Online Transfer"}),/Screenshot is required/);
  await assert.rejects(()=>fn(acc,{...payload,fundsType:"Cash Payment"}),/Missing receipt number/);
  assert.equal(writes.length,0);
  const transfer=await fn(acc,{...payload,fundsType:"Online Transfer",screenshots:[{dataUrl:"test-image"}]});
  assert.equal(transfer.settleAmount,80);assert.equal(writes[0].user_id,"member-1");assert.equal(writes[0].cash_out,80);assert.equal(writes[0].screenshot,"verified-image");
  const cash=await fn(acc,{...payload,fundsType:"Cash Payment",receiptNumber:"TEST-1"});
  assert.equal(cash.settleAmount,80);assert.equal(writes[1].user_id,"member-1");assert.equal(writes[1].orders_raw,"TEST-1");
});
