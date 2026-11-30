import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PR_APPROVAL_ACTION,PR_APPROVAL_PAGE,PR_APPROVAL_PATH,prApprovalAccess,parsePrApprovalRead,parsePrApprovalWrite,prApprovalSource,prApprovalError} from "../lib/pr-approval-policy.mjs";
import {parseCenterDetail,projectCenterRow} from "../lib/approval-center-policy.mjs";
import {normalizePrForm} from "../lib/purchase-requisition-data.mjs";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const row={pageId:"71",pageKey:PR_APPROVAL_PAGE,routePath:PR_APPROVAL_PATH,isEnabled:true,accessLevel:"edit"};
const grants=Object.fromEntries(["orders.operations.view","orders.operations.export"].map(key=>[key,{allowed:true,scope:"all"}]));
const account=(pages=[row],extra={})=>({name:"Test",teamMemberId:"a",pageAccess:{pages},featureAccess:{mode:"enforced",grants},...extra});
const rev="a".repeat(64),input={number:"158",operation:"submit",id:null,revision:rev,confirmed:true};
test("PR access is explicit, not inherited or expanded, and writes require edit/admin",()=>{
 for(const a of [null,{},account([],{isAdmin:true,allowedPages:[PR_APPROVAL_PATH]}),account([{...row,isEnabled:false}]),account([{...row,routePath:"/next/approvals"}]),account([row],{featureAccess:{mode:"legacy"}}),account([row],{featureAccess:{mode:"enforced",grants:{...grants,"orders.operations.export":{allowed:true,scope:"own"}}}})])assert.equal(prApprovalAccess(a),false);
 assert.equal(prApprovalAccess(account()),true);
 assert.equal(prApprovalAccess(account([{...row,accessLevel:"view"}])),true);
 assert.equal(prApprovalAccess(account([{...row,accessLevel:"view"}]),true),false);
 assert.equal(prApprovalAccess(account(),true),true);
});
test("route inputs require exact revision, authenticated confirmation, proper decision and no injected document or ink",()=>{
 assert.equal(parsePrApprovalWrite(input).operation,"submit");
 for(const value of [{...input,actor:"evil"},{...input,form:{}},{...input,confirmed:false},{...input,number:"001"},{...input,revision:"short"},{...input,id:"9223372036854775808"},{...input,operation:"decide",id:"1",decision:"approve",signature:"0"},{...input,operation:"decide",id:"1",decision:"reject",reason:" "}])assert.throws(()=>parsePrApprovalWrite(value));
 assert.equal(parsePrApprovalWrite({...input,operation:"decide",id:"1",decision:"approve",signature:"2"}).signature,"2");
 assert.equal(parsePrApprovalRead(new URLSearchParams({number:"158",download:"certificate",revision:rev})).number,"158");
 for(const q of ["number=158&number=159","number=1&download=certificate","number=1&actor=other","number=1&revision="+rev])assert.throws(()=>parsePrApprovalRead(new URLSearchParams(q)));
});
test("Center only accepts the exact PR action/subject contract and current source adapter; stale approval cannot be shown as current",()=>{
 const raw={id:"8",actionKey:PR_APPROVAL_ACTION,subjectKey:"pr:158",status:"approved",isCurrent:true,approvedCount:2,requiredCount:2};
 const source=prApprovalSource(raw);
 assert.equal(source.href,PR_APPROVAL_PATH+"?number=158");
 assert.equal(parseCenterDetail(new URLSearchParams({id:"8",action:raw.actionKey,subject:raw.subjectKey})).target.subjectKey,"pr:158");
 assert.equal(prApprovalSource({...raw,subjectKey:"order:158"}),null);
 assert.equal(prApprovalSource({...raw,actionKey:"made.up"}),null);
 assert.equal(projectCenterRow(raw,null),null);
 assert.equal(projectCenterRow(raw,{...source,stale:true}).status,"reapproval_required");
 assert.equal(projectCenterRow({...raw,isCurrent:false},source).status,"superseded");
});
test("server rejects stale, unauthorized and forged PR writes before sending a DB mutation",async()=>{
 const form=normalizePrForm({prNumber:"PR-158",items:[{sourceRowId:"1",description:"Motor",quantity:"2"}]});
 let rpcResult={ok:true,document:{form,source:{items:[{id:1}]}},request:null,currentRevision:rev,canSubmit:true,ruleEnabled:true};
 let refreshed=form, calls=[];
 const deps={rpc:async(name,args)=>{calls.push([name,args]);return name==="erp_pr_approval_access_v1"?true:rpcResult;},
  signatureMemberId:a=>a.teamMemberId,prApprovalAccess,prApprovalError,PR_APPROVAL_ACTION,validPrNumber:v=>/^[1-9][0-9]{0,9}$/.test(v),normalizePrForm,
  prRefreshItemsFromOrder:async()=>refreshed,validateOrderApprovalPdfCertificate:()=>null,REVIEW_SIGN_ERRORS:{},directPageAccessLevel:()=> "edit"};
 const src=read("lib/pr-approval-service.js").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 const service=new Function(...Object.keys(deps),src+";return {getPrApproval,changePrApproval,prApprovalDocument,checkPrCenterSource,verifyPrApprovalAccess};")(...Object.values(deps));
 assert.equal(await service.verifyPrApprovalAccess(account([])),false);assert.equal(calls.length,0);
 await assert.rejects(service.changePrApproval(account([]),input),{status:403});assert.equal(calls.length,0);
 assert.equal((await service.getPrApproval(account(),"158")).canSubmit,true);
 refreshed=normalizePrForm({...form,notes:"changed"});
 assert.equal((await service.getPrApproval(account(),"158")).canSubmit,false);
 const before=calls.length;
 await assert.rejects(service.changePrApproval(account(),input),{status:409});
 assert.equal(calls.length,before+1);assert.equal(calls.at(-1)[1].p_operation,"read");
 refreshed=form;await service.changePrApproval(account(),input);
 const mutation=calls.at(-1)[1];
 assert.equal(mutation.p_operation,"submit");assert.equal(mutation.p_actor,"a");assert.equal(mutation.p_revision,rev);
 assert.equal(Object.hasOwn(mutation,"p_document"),false);
 await assert.rejects(service.prApprovalDocument(account(),{number:"158",download:"preview",revision:"b".repeat(64)}),{status:409});
});
test("new pilot never changes ordinary PR saves or exports and is gated at existing entry, page and API",()=>{
 const p=read("app/operations-orders/purchase-requisition/page.jsx");
 assert.match(p,/if \(prApprovalAccess\(gate.account\)\)/);
 assert.match(p,/await verifyPrApprovalAccess\(gate.account\)/);
 const page=read("app/operations-orders/purchase-requisition/approval/page.jsx");
 assert.match(page,/await verifyPrApprovalAccess\(gate.account\)/);
 const route=read("app/api/approvals/purchase-requisition/route.js");
 assert.match(route,/getDirectAccountGate\(\["Requested Orders","Operations Orders"\]\)/);
 assert.match(route,/readReviewSignRequest\(request\)/);
 assert.match(route,/private, no-store/);
 for(const path of ["app/api/orders/purchase-requisition/route.js","app/api/orders/purchase-requisition/save/route.js"]){
  assert.doesNotMatch(read(path),/erp_pr_approval|prApproval/);
 }
 assert.match(read("lib/purchase-requisition-render.js"),/if \(!approvalPreview && !approvalCertificate\)/);
 assert.match(read("components/approvals/ApprovalCenterClient.jsx"),/data.subjectKey.startsWith\("order:"\)/);
});
