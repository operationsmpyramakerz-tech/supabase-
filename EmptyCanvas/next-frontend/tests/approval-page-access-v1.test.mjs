import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  APPROVAL_CENTER_PAGE as center,
  APPROVAL_SETTINGS_PAGE as settings,
  canOpenApprovalsCenter,
  hasExplicitApprovalPageAccess,
} from "../lib/approval-page-access-policy.mjs";
import { canManageSignatureSettings } from "../lib/approval-settings-policy.mjs";
const paths = {[center]:"/next/approvals",[settings]:"/next/approval-settings"};
const row = (pageKey,extra={})=>({pageId:pageKey===center?"71":"72",pageKey,routePath:paths[pageKey],isEnabled:true,accessLevel:"edit",...extra});
const features={mode:"enforced",grants:{"account.view":{allowed:true,scope:"all"},"account.signature_settings_manage":{allowed:true,scope:"all"}}};
const account=(rows=[],extra={})=>({teamMemberId:"member-a",featureAccess:features,pageAccess:{pages:rows},...extra});
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");

test("the two page toggles are independent, fail closed by default and require exact assigned rows",()=>{
  for (const a of [null,{},account(),account([],{role:"admin",isAdmin:true,allowedPages:["Approvals Center","Signature & Approval Settings",paths[center],paths[settings]]}),
      account([row(center,{pageId:""}),row(settings,{isEnabled:false})]),
      account([{pageId:"1",pageKey:"account",routePath:"/next/account",isEnabled:true,accessLevel:"admin",aliases:[center,settings]}]),
      account([row(center,{routePath:"/next/account"}),row(settings,{accessLevel:"bogus"})])]){
    assert.equal(canOpenApprovalsCenter(a),false);
    assert.equal(canManageSignatureSettings(a),false);
  }
  assert.equal(canOpenApprovalsCenter(account([row(center)])),true);
  assert.equal(canManageSignatureSettings(account([row(center)])),false);
  assert.equal(canOpenApprovalsCenter(account([row(settings)])),false);
  assert.equal(canManageSignatureSettings(account([row(settings)])),true);
  assert.equal(canOpenApprovalsCenter(account([row(center)],{featureAccess:{mode:"legacy"}})),true);
  assert.equal(canManageSignatureSettings(account([row(settings)],{featureAccess:{mode:"legacy"}})),false);
  assert.equal(canManageSignatureSettings(account([row(settings)],{featureAccess:{mode:"enforced",grants:{"account.view":{allowed:true,scope:"all"}}}})),false);
  assert.equal(canManageSignatureSettings(account([row(settings)],{featureAccess:{mode:"enforced",grants:{...features.grants,"account.signature_settings_manage":{allowed:true,scope:"own"}}}})),false);
  assert.equal(canOpenApprovalsCenter(account([row(center)],{featureAccess:{mode:"enforced",grants:{"account.view":{allowed:false,scope:"all"}}}})),false);
});

test("a live check uses the authenticated member, never an alias or client ID, and denies stale or failed access",async()=>{
 const source=read("lib/approval-page-access-server.js").replace(/^import .*;$/gm,"").replace("export async function","async function");
 const calls=[];
 let result=true;
 const rpc=async(name,args)=>{calls.push({name,args});if(result instanceof Error)throw result;return result;};
 const service=new Function("rpc","hasExplicitApprovalPageAccess",source+";return verifyApprovalPageAccess;")(rpc,hasExplicitApprovalPageAccess);
 assert.equal(await service(account(),center),false);
 assert.equal(await service(account([row(center)],{teamMemberId:"bad member id"}),center),false);
 assert.equal(calls.length,0);
 assert.equal(await service(account([row(center)]),center),true);
 assert.deepEqual(calls.at(-1),{name:"erp_approval_page_access_v1",args:{p_member_id:"member-a",p_page_key:center}});
 result=false;assert.equal(await service(account([row(center)]),center),false);
 result=new Error("connection failed");assert.equal(await service(account([row(center)]),center),false);
 result={ok:true};assert.equal(await service(account([row(center)]),center),false);
});

test("all UI entry points and direct center/settings routes enforce the page switches",()=>{
 const menu=read("components/UserProfileMenu.jsx");
 assert.match(menu,/canOpenApprovalsCenter\(account\) \? \(/);
 assert.doesNotMatch(menu,/\/next\/approval-settings/);
 assert.match(menu,/featureAllowed\(account, "account.view"\) \? \(/);
 assert.match(read("app/users-center/page.jsx"),/canManageSignatureSettings\(account\).*verifyApprovalPageAccess\(account, APPROVAL_SETTINGS_PAGE\)/);
 for(const path of ["app/approvals/page.jsx","app/api/approvals/route.js","app/api/approvals/detail/route.js"]){
  const src=read(path);
  assert.match(src,/canOpenApprovalsCenter\(gate.account\)/);
  assert.match(src,/verifyApprovalPageAccess\(gate.account,APPROVAL_CENTER_PAGE\)/);
 }
 for(const path of ["app/api/approval-settings/route.js"]){
  const src=read(path);
  assert.match(src,/canManageSignatureSettings\(gate.account\)/);
  assert.match(src,/verifyApprovalPageAccess\(gate.account,APPROVAL_SETTINGS_PAGE\)/);
 }
 const settingsRoute=read("app/api/approval-settings/route.js");
 assert.match(settingsRoute,/export async function GET\(\)[\s\S]*getApprovalSettings\(await settingsAccount\(\)\)/);
 assert.match(settingsRoute,/export async function POST\(request\)[\s\S]*const account=await settingsAccount\(\)/);
 assert.match(read("lib/orders-review-sign.js"),/raw.surface==="center"&&\(!canOpenApprovalsCenter\(account\)\|\|!await verifyApprovalPageAccess\(account,APPROVAL_CENTER_PAGE\)\)/);
 const pageCatalog=read("lib/users-center-data.js");
 assert.match(pageCatalog,/page.isAssignable && page.isActive/);
 // Registration uses the existing DB-driven list; no global nav entry or
 // extra per-member mutation endpoint is needed.
 assert.match(pageCatalog,/selectAll\("app_pages"/);
});

// Exercise the actual route handlers with isolated dependencies so unauthorized
// callers cannot reach the protected data operations, even with a stale cache.
function loadHandlers(path, deps, names) {
 const src = read(path).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 return new Function(...Object.keys(deps),src+";return {"+names.join(",")+"};")(...Object.values(deps));
}
test("direct API requests are refused before accessing records or accepting settings changes",async()=>{
 let current=account(), live=true, calls=[];
 const deps={
  NextResponse:{json:(data,{status})=>({data,status})},
  getDirectAccountGate:async()=>({ok:true,account:current}),
  APPROVAL_CENTER_PAGE:center,APPROVAL_SETTINGS_PAGE:settings,canOpenApprovalsCenter,canManageSignatureSettings,
  verifyApprovalPageAccess:async()=>live,
  centerError:(message,status)=>Object.assign(new Error(message),{centerPublicError:true,status}),
  parseCenterFilters:()=>({}),parseCenterDetail:()=>({}),
  getCenterQueue:async()=>{calls.push("queue");return {items:[]};},
  getCenterDetail:async()=>{calls.push("detail");return {id:"1"};},
  getApprovalSettings:async()=>{calls.push("settings");return {rules:[]};},
  readApprovalSettingsRequest:async()=>({}),
  saveApprovalSettings:async()=>{calls.push("save");return {ok:true};},
 };
 const queue=loadHandlers("app/api/approvals/route.js",deps,["GET"]);
 const detail=loadHandlers("app/api/approvals/detail/route.js",deps,["GET"]);
 const manage=loadHandlers("app/api/approval-settings/route.js",deps,["GET","POST"]);
 const request={url:"https://example.test/next/api/approvals"};
 const requestAll=()=>Promise.all([queue.GET(request),detail.GET(request),manage.GET(),manage.POST(request)]);
 for(current of [account(),account([],{role:"admin",isAdmin:true})]){
  assert.deepEqual((await requestAll()).map(r=>r.status),[403,403,403,403]);
  assert.deepEqual(calls,[]);
 }
 current=account([row(center)]);
 assert.deepEqual((await requestAll()).map(r=>r.status),[200,200,403,403]);
 assert.deepEqual(calls,["queue","detail"]);calls=[];
 current=account([row(settings)]);
 assert.deepEqual((await requestAll()).map(r=>r.status),[403,403,200,200]);
 assert.deepEqual(calls,["settings","save"]);calls=[];
 current=account([row(center),row(settings)]);live=false;
 assert.deepEqual((await requestAll()).map(r=>r.status),[403,403,403,403]);
 assert.deepEqual(calls,[]);
});

test("the existing Orders Review workflow remains accessible without the new Center page grant",async()=>{
 const {parseReviewSignInput,requiresSignedOrderReview,reviewSignError,REVIEW_SIGN_ERRORS}=await import("../lib/orders-review-sign-policy.mjs");
 let live=true,checkCalls=0,orderCalls=0;
 const {reviewSignAction}=loadHandlers("lib/orders-review-sign.js",{
  rpc:async()=>{orderCalls++;return {ok:true,canAct:true};},
  signatureMemberId:()=> "member-a",APPROVAL_CENTER_PAGE:center,canOpenApprovalsCenter,
  verifyApprovalPageAccess:async()=>{checkCalls++;return live;},
  featureAllowed:()=>true,directPageAccessLevel:()=> "edit",directPageMutationAccess:()=>true,
  invalidateLegacyReviewCaches:async()=>{},parseReviewSignInput,requiresSignedOrderReview,reviewSignError,REVIEW_SIGN_ERRORS,
 },["reviewSignAction"]);
 const base={action:"orders.review.request_products",number:"158",surface:"review"};
 const noPage=account([],{name:"Sample"});
 assert.equal((await reviewSignAction(noPage,base,"read")).ok,true);
 assert.equal(checkCalls,0);
 await assert.rejects(reviewSignAction(noPage,{...base,surface:"center"},"read"),{status:403});
 assert.equal(orderCalls,1);
 const allowed=account([row(center)],{name:"Sample"});
 assert.equal((await reviewSignAction(allowed,{...base,surface:"center"},"read")).ok,true);
 live=false;
 await assert.rejects(reviewSignAction(allowed,{...base,surface:"center"},"read"),{status:403});
 assert.equal(orderCalls,2);
 assert.equal((await reviewSignAction(allowed,base,"read")).ok,true);
 assert.equal(orderCalls,3);
});
