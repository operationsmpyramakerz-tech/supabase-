import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { authorizeOrderSource, orderSource, parseCenterFilters, parseCenterDetail, projectCenterDetail, projectCenterRow } from "../lib/approval-center-policy.mjs";
const request={id:"44",actionKey:"orders.review.request_products",subjectKey:"order:158",ownerMemberId:"owner",status:"pending",isCurrent:true,cycle:2,mode:"sequential",approvedCount:1,requiredCount:2,createdAt:"2026-11-30T12:00:00Z",awaitingMember:true};
const record={order_number:158,order_type:"Request Products",team_member_id:"owner",issue_description:""};
const check=(overrides={})=>authorizeOrderSource({request,actor:"reviewer",rows:[record],canViewOwn:false,canViewReview:true,reviewerIds:["owner"],...overrides});
test("filters and selectors refuse forged actor, unknown action, and invalid cursors",()=>{
  assert.deepEqual(parseCenterFilters(new URLSearchParams("scope=assigned&status=pending&before=40")),{scope:"assigned",status:"pending",beforeId:"40",limit:30});
  for(const query of ["actor=evil","scope=admin","status=invalid","before=0","before=9223372036854775808","scope=all&scope=owned"])assert.throws(()=>parseCenterFilters(new URLSearchParams(query)));
  const query=new URLSearchParams({id:"44",action:request.actionKey,subject:request.subjectKey});
  assert.equal(parseCenterDetail(query).target.subjectKey,"order:158");
  query.set("subject","../../secret");assert.throws(()=>parseCenterDetail(query));
  assert.equal(orderSource({...request,actionKey:"unknown.action"}),null);
});
test("queue membership is not a grant: current source identity, type and permission must match",()=>{
  assert.equal(check().href,"/next/orders-review/request-products?q=ORD-158");
  assert.equal(check({actor:"owner",canViewOwn:true,canViewReview:false}).href,"/next/orders/request-products?q=ORD-158");
  assert.equal(check({reviewerIds:["another"]}),null);
  assert.equal(check({canViewReview:false}),null);
  assert.equal(check({rows:[{...record,team_member_id:"other"}]}),null);
  assert.equal(check({rows:[record,{...record,team_member_id:"other"}]}),null);
  assert.equal(check({rows:[{...record,issue_description:"Created from proposal: test"}]}),null);
  assert.equal(check({rows:[{...record,order_type:"Withdraw Products"}]}),null);
  assert.equal(check({rows:Array.from({length:1000},()=>record)}),null);
  assert.equal(check({request:{...request,actionKey:"tasks.delivery"}}),null);
  assert.equal(check({actor:"owner",canViewOwn:false,canViewReview:false}),null);
});
test("rows and histories expose only the explicitly authorized display fields",()=>{
  const raw={...request,documentSnapshot:{secret:"material"},workflowSnapshot:{secret:"policy"},signaturePng:"private",documentRevision:"hash",ownerMemberId:"owner",assignments:[{ordinal:1,label:"Signer",stageStatus:"signed",memberId:"SECRET"}],decisions:[{id:"9",actorName:"Signer",decision:"return",reason:"Please update",decidedAt:"now",signaturePng:"ink",signatureDigest:"hash",actorMemberId:"secret"}],events:[{data:"secret"}]};
  const projected=projectCenterDetail(raw,check());
  assert.equal(projected.decisions[0].reason,"Please update");
  assert.deepEqual(Object.keys(projected.assignments[0]),["ordinal","label","stageStatus"]);
  for(const key of ["ownerMemberId","documentSnapshot","workflowSnapshot","signaturePng","signatureDigest","documentRevision","events","actorMemberId","memberId"])
    assert.ok(!JSON.stringify(projected).includes('"'+key+'"'));
  assert.equal(projectCenterRow({...raw,isCurrent:false},check()).status,"superseded");
  assert.equal(projectCenterRow({...raw,isCurrent:false},check()).awaitingMember,false);
  assert.equal(projectCenterRow({...raw,approvedCount:3},check()),null);
  assert.equal(projectCenterDetail(raw,null),null);
});
test("existing engine kept read-only, APIs independently authenticate, shell routes registered",()=>{
  const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
  const server=read("../lib/approval-center.js");
  assert.match(server,/includeDocument:false,includeSignatures:false,checkCurrent:false/);
  assert.match(server,/fresh:true/);
  assert.doesNotMatch(server,/erp_approval_(start|decide)_v1/);
  for(const filename of ["../app/api/approvals/route.js","../app/api/approvals/detail/route.js"]){
    const route=read(filename);
    assert.match(route,/getDirectAccountGate\(\[\]\)/);
    assert.match(route,/canOpenApprovalsCenter\(gate.account\)/);
    assert.match(route,/verifyApprovalPageAccess\(gate.account,APPROVAL_CENTER_PAGE\)/);
    assert.match(route,/private, no-store/);
    assert.doesNotMatch(route,/export async function (POST|PATCH|PUT|DELETE)/);
  }
  const shell=read("../components/PersistentAppShell.jsx");
  assert.match(shell,/"\/approval-settings": \{ title: "Approval Settings"/);
  assert.match(shell,/"\/approvals": \{ title: "Approvals Center"/);
  const page=read("../app/approval-settings/page.jsx");
  assert.doesNotMatch(page,/bodyClass="page-account/);
  assert.match(page,/canManageSignatureSettings\(gate.account\)/);
});
