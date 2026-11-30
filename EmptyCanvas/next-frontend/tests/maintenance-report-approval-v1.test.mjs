import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {MAINTENANCE_REPORT_APPROVAL_ACTION,MAINTENANCE_REPORT_APPROVAL_PAGE,MAINTENANCE_REPORT_APPROVAL_PATH,maintenanceReportApprovalAccess,parseMaintenanceReportApprovalRead,parseMaintenanceReportApprovalWrite,maintenanceReportApprovalSource,maintenanceReportApprovalError,validMaintenanceReportNumber} from "../lib/maintenance-report-approval-policy.mjs";
import {parseCenterDetail,projectCenterRow} from "../lib/approval-center-policy.mjs";
import {maintenanceReportPayload} from "../lib/maintenance-report-approval-document.mjs";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const page={pageId:"71",pageKey:MAINTENANCE_REPORT_APPROVAL_PAGE,routePath:MAINTENANCE_REPORT_APPROVAL_PATH,isEnabled:true,accessLevel:"edit"};
const grants=Object.fromEntries(["orders.maintenance.view","orders.maintenance.details","orders.maintenance.export"].map(key=>[key,{allowed:true,scope:"all"}]));
const account=(pages=[page],extra={})=>({name:"Test",teamMemberId:"a",pageAccess:{pages},featureAccess:{mode:"enforced",grants},...extra});
const rev="a".repeat(64),input={number:"158",operation:"submit",id:null,revision:rev,confirmed:true};
const doc={reportKind:"saved-maintenance-technical-report-v1",orderNumber:"158",sourceOwner:"owner",rows:[
 {id:"1",order_type:"Request Maintenance",order_number:"158",team_member_id:"owner",notion_created_time:"2026-11-22T12:00:00Z"},
 {id:"2",order_type:"Request Maintenance",order_number:"158",team_member_id:"owner",notion_created_time:"2026-11-23T12:00:00Z"},
]};
const serialize=row=>({createdByName:"School",productName:"Component "+row.id,issueDescription:"Initial issue",maintenanceLogs:[{repairAction:"فحص power 80%",sparePartsNeededEntries:[{id:"part1",name:"Belt",qty:1},{id:"part1",name:"Belt",qty:2},{id:"part2",name:"Belt",qty:1}],maintenanceChecklist:["Test"],technicianName:"Tech",loggedAt:"2026-11-25T10:00:00Z"},{repairAction:"Second log",technicianName:"Tech"}]});
test("Maintenance report requires live explicit pilot and all existing maintenance scope",()=>{
 for(const a of [null,{},account([],{isAdmin:true,allowedPages:[MAINTENANCE_REPORT_APPROVAL_PATH]}),account([{...page,isEnabled:false}]),account([{...page,routePath:"/next/approvals"}]),account([page],{featureAccess:{mode:"legacy"}}),account([page],{featureAccess:{mode:"enforced",grants:{...grants,"orders.maintenance.details":{allowed:true,scope:"own"}}}})])assert.equal(maintenanceReportApprovalAccess(a),false);
 assert.equal(maintenanceReportApprovalAccess(account()),true);
 assert.equal(maintenanceReportApprovalAccess(account([{...page,accessLevel:"view"}])),true);
 assert.equal(maintenanceReportApprovalAccess(account([{...page,accessLevel:"view"}]),true),false);
 assert.equal(maintenanceReportApprovalAccess(account(),true),true);
});
test("Requests require exact revision, explicit confirmation and cannot send arbitrary report/actor/ink",()=>{
 assert.equal(parseMaintenanceReportApprovalWrite(input).operation,"submit");
 for(const value of [{...input,actor:"evil"},{...input,document:{}},{...input,confirmed:false},{...input,number:"001"},{...input,revision:"short"},{...input,id:"9223372036854775808"},{...input,operation:"decide",id:"1",decision:"approve",signature:"0"},{...input,operation:"decide",id:"1",decision:"reject",reason:" "}])assert.throws(()=>parseMaintenanceReportApprovalWrite(value));
 assert.equal(parseMaintenanceReportApprovalRead(new URLSearchParams({number:"158",download:"certificate",revision:rev})).number,"158");
 for(const q of ["number=158&number=159","number=1&download=certificate","number=1&actor=other","number=1&revision="+rev])assert.throws(()=>parseMaintenanceReportApprovalRead(new URLSearchParams(q)));
});
test("All saved component logs and stored quantities are preserved without consulting current catalogue prices",()=>{
 const p=maintenanceReportPayload(doc,serialize);
 assert.equal(p.teamMember,"School");assert.equal(p.createdAt.toISOString(),"2026-11-22T12:00:00.000Z");
 assert.equal(p.componentLogs.length,4);
 assert.equal(p.componentLogs[0].repairAction,"فحص power 80%");
 assert.equal(p.componentLogs[1].logLabel,"Log Two");
 assert.equal(p.componentLogs[0].sparePartsNeeded.length,2);
 assert.equal(p.componentLogs[0].sparePartsNeeded[0].qty,3);
 assert.deepEqual(p.sparePartColumns,["component","qty"]);
 assert.equal(maintenanceReportPayload({...doc,rows:[{...doc.rows[0],notion_created_time:null}]},serialize),null);
 assert.equal(maintenanceReportPayload({...doc,rows:[doc.rows[0],doc.rows[0]]},serialize),null);
 assert.equal(maintenanceReportPayload({...doc,rows:[{...doc.rows[0],team_member_id:"other"}]},serialize),null);
 assert.equal(maintenanceReportPayload(doc,row=>({...serialize(row),maintenanceLogs:row.id==="2"?[]:serialize(row).maintenanceLogs})),null);
});
test("Center only accepts dedicated maintenance-report subject, never the initial maintenance request action",()=>{
 const raw={id:"8",actionKey:MAINTENANCE_REPORT_APPROVAL_ACTION,subjectKey:"maintenance-report:158",status:"approved",isCurrent:true,approvedCount:2,requiredCount:2};
 const source=maintenanceReportApprovalSource(raw);
 assert.equal(source.href,MAINTENANCE_REPORT_APPROVAL_PATH+"?number=158");
 assert.equal(parseCenterDetail(new URLSearchParams({id:"8",action:raw.actionKey,subject:raw.subjectKey})).target.subjectKey,raw.subjectKey);
 assert.equal(maintenanceReportApprovalSource({...raw,subjectKey:"order:158"}),null);
 assert.equal(maintenanceReportApprovalSource({...raw,actionKey:"orders.review.request_maintenance"}),null);
 assert.equal(projectCenterRow(raw,null),null);
 assert.equal(projectCenterRow(raw,{...source,stale:true}).status,"reapproval_required");
 assert.equal(projectCenterRow({...raw,isCurrent:false},source).status,"superseded");
});
test("Server gate and stale report checks prohibit forged or unauthorized writes",async()=>{
 let result={ok:true,document:doc,request:null,currentRevision:rev,canSubmit:true,ruleEnabled:true};const calls=[];
 const deps={rpc:async(name,args)=>{calls.push([name,args]);return name==="erp_maintenance_report_approval_access_v1"?true:result;},signatureMemberId:a=>a.teamMemberId,
  maintenanceReportApprovalAccess,maintenanceReportApprovalError,MAINTENANCE_REPORT_APPROVAL_ACTION,validMaintenanceReportNumber,maintenanceReportPayload,
  serializeOperationsOrderDetail:serialize,validateOrderApprovalPdfCertificate:()=>null,REVIEW_SIGN_ERRORS:{},directPageAccessLevel:()=> "edit"};
 const src=read("lib/maintenance-report-approval-service.js").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 const service=new Function(...Object.keys(deps),src+";return {getMaintenanceReportApproval,changeMaintenanceReportApproval,maintenanceReportApprovalDocument,verifyMaintenanceReportApprovalAccess};")(...Object.values(deps));
 assert.equal(await service.verifyMaintenanceReportApprovalAccess(account([])),false);assert.equal(calls.length,0);
 await assert.rejects(service.changeMaintenanceReportApproval(account([]),input),{status:403});assert.equal(calls.length,0);
 assert.equal((await service.getMaintenanceReportApproval(account(),"158")).canSubmit,true);
 result={...result,document:{...doc,rows:[]}};
 assert.equal((await service.getMaintenanceReportApproval(account(),"158")).canSubmit,false);
 const before=calls.length;await assert.rejects(service.changeMaintenanceReportApproval(account(),input),{status:409});
 assert.equal(calls.length,before+1);assert.equal(calls.at(-1)[1].p_operation,"read");
 result={...result,document:doc};await service.changeMaintenanceReportApproval(account(),input);
 const mutation=calls.at(-1)[1];assert.equal(mutation.p_operation,"submit");assert.equal(mutation.p_actor,"a");assert.equal(mutation.p_revision,rev);assert.equal(Object.hasOwn(mutation,"p_document"),false);
 await assert.rejects(service.maintenanceReportApprovalDocument(account(),{number:"158",download:"preview",revision:"b".repeat(64)}),{status:409});
});
test("Dedicated UI, server endpoint and certificate never replace legacy maintenance log/download/receipt flows",()=>{
 const p=read("app/maintenance-orders/page.jsx");assert.match(p,/maintenanceReportApprovalAccess\(gate.account\) && await/);
 const route=read("app/api/approvals/maintenance-report/route.js");assert.match(route,/getDirectAccountGate\(\["Maintenance Orders"\]\)/);assert.match(route,/readReviewSignRequest\(request\)/);assert.match(route,/private, no-store/);
 const modal=read("components/orders/MaintenanceHeavyModals.jsx");assert.match(modal,/reportApprovalEnabled &&/);assert.match(modal,/onDone\(group\)/);assert.match(modal,/Upload Signed Maintenance Report/);
 assert.doesNotMatch(read("app/api/orders/maintenance/mutations-direct/route.js"),/erp_maintenance_report_approval/);
 const pdf=read("lib/maintenanceReceiptPdf.js");assert.match(pdf,/drawSignatureFooters\(\);/);assert.match(pdf,/!templateMode && params.approvalCertificate/);assert.match(pdf,/!templateMode && params.reportApprovalCertificate/);
});
