import "server-only";
import {PassThrough} from "node:stream";
import {rpc} from "./supabase-rest";
import {signatureMemberId} from "./signature-image-policy.mjs";
import {maintenanceReportApprovalAccess,maintenanceReportApprovalError,MAINTENANCE_REPORT_APPROVAL_ACTION,validMaintenanceReportNumber} from "./maintenance-report-approval-policy.mjs";
import {maintenanceReportPayload} from "./maintenance-report-approval-document.mjs";
import {serializeOperationsOrderDetail} from "./order-details-data";
import {validateOrderApprovalPdfCertificate} from "./order-approval-pdf-policy.mjs";
import {directPageAccessLevel} from "./order-action-auth";
import {REVIEW_SIGN_ERRORS} from "./orders-review-sign-policy.mjs";

const errors={
 maintenance_report_required:[409,"Choose one active, supervisor-approved maintenance order with saved logs for all components."],
 approver_access_required:[409,"Every configured approver needs Edit access to Maintenance Report Approvals and All-scope Maintenance Orders View / Details / Export permissions."],
 invalid_document:[409,"The saved maintenance report is too large or invalid for the pilot."],
 ...REVIEW_SIGN_ERRORS,
};
const payloadFor=document=>maintenanceReportPayload(document,serializeOperationsOrderDetail);
export async function verifyMaintenanceReportApprovalAccess(account){
 if(!maintenanceReportApprovalAccess(account))return false;
 try{return await rpc("erp_maintenance_report_approval_access_v1",{p_actor:signatureMemberId(account)})===true;}catch{return false;}
}
async function reportCall(account,number,operation,params={}){
 if(!validMaintenanceReportNumber(number)||!maintenanceReportApprovalAccess(account,["submit","decide"].includes(operation)))throw maintenanceReportApprovalError("Maintenance Report Approvals access denied.",403);
 const actor=signatureMemberId(account),name=String(account.name||account.username||"").trim().slice(0,160);
 if(!name)throw maintenanceReportApprovalError("Account identity unavailable.",403);
 let result;
 try{result=await rpc("erp_maintenance_report_approval_v1",{p_number:number,p_actor:actor,p_actor_name:name,p_operation:operation,
  p_request:params.id??null,p_revision:params.revision??null,p_signature:params.signature??null,p_decision:params.decision??null,
  p_reason:params.reason??null,p_confirmed:params.confirmed===true});}
 catch{throw maintenanceReportApprovalError("Maintenance approval service unavailable. Check the Phase 9 SQL installation.",503);}
 if(result?.ok!==true){const [status,message]=errors[result?.code]||[403,"Maintenance Report Approval unavailable or outside your access."];throw maintenanceReportApprovalError(message,status);}
 return result;
}
export async function getMaintenanceReportApproval(account,number){
 const data=await reportCall(account,number,"read"),r=data.request;
 const fresh=Boolean(payloadFor(data.document));
 return {ok:true,number,sourceHref:"/next/maintenance-orders",reportTitle:"Maintenance Report · ORD-"+number,currentRevision:data.currentRevision,
  ruleEnabled:data.ruleEnabled===true,fresh,canSubmit:fresh&&data.canSubmit===true,canAct:fresh&&data.canAct===true,
  signatureVersion:data.signatureVersion??null,
  request:r?{id:r.id,mode:r.mode,status:!fresh&&["pending","approved"].includes(r.status)?"reapproval_required":r.effectiveStatus||r.status,cycle:r.cycle,approvedCount:r.approvedCount,requiredCount:r.requiredCount,
   verifiedCurrentApproval:fresh&&r.verifiedCurrentApproval===true,
   assignments:(r.assignments||[]).map(x=>({ordinal:x.ordinal,label:x.label,stageStatus:x.stageStatus})),
   decisions:(r.decisions||[]).map(x=>({id:x.id,actorName:x.actorName,decision:x.decision,reason:x.reason,decidedAt:x.decidedAt}))}:null};
}
export async function changeMaintenanceReportApproval(account,input){
 const current=await reportCall(account,input.number,"read");
 if(current.currentRevision!==input.revision||(current.request?.id??null)!==input.id||!payloadFor(current.document))
   throw maintenanceReportApprovalError("The saved maintenance report has changed or is incomplete. Refresh and review the current report.",409);
 await reportCall(account,input.number,input.operation,input);
 return {ok:true};
}
export async function maintenanceReportApprovalDocument(account,{number,download,revision}){
 const data=download==="certificate"?await reportCall(account,number,"certificate",{revision}):await reportCall(account,number,"read");
 if(download==="preview"&&data.currentRevision!==revision)throw maintenanceReportApprovalError("This version has changed. Refresh the approval page.",409);
 const payload=payloadFor(data.document);
 if(!payload)throw maintenanceReportApprovalError("Save complete maintenance logs before reviewing or signing.",409);
 let certificate=null;
 if(download==="certificate"){
  try{certificate=validateOrderApprovalPdfCertificate(data.certificate,{p_number:number,p_action:MAINTENANCE_REPORT_APPROVAL_ACTION});}catch{}
  if(!certificate||certificate.revision!==revision)throw maintenanceReportApprovalError("Current electronic report approval could not be verified.",409);
 }
 return {payload:{...payload,reportApprovalRevision:revision},certificate};
}
export async function renderMaintenanceReportApprovalPdf(payload,certificate){
 const {default:renderer}=await import("./maintenanceReceiptPdf");
 const out=new PassThrough(),chunks=[];
 out.on("data",chunk=>chunks.push(chunk));
 const finished=new Promise((resolve,reject)=>{out.once("end",resolve);out.once("error",reject);});
 await Promise.all([renderer.pipeMaintenanceReceiptPDF({...payload,reportApprovalPreview:!certificate,reportApprovalCertificate:certificate},out),finished]);
 return Buffer.concat(chunks);
}
export async function checkMaintenanceReportCenterSource(account,request,source){
 if(!source||!maintenanceReportApprovalAccess(account)||!directPageAccessLevel(account,["Maintenance Orders"]))return null;
 try{const result=await reportCall(account,source.number,"center",{id:request.id});return {...source,stale:result.stale===true};}
 catch{return null;}
}
