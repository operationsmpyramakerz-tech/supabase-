import "server-only";
import {rpc} from "./supabase-rest";
import {signatureMemberId} from "./signature-image-policy.mjs";
import {prApprovalAccess,prApprovalError,PR_APPROVAL_ACTION,validPrNumber} from "./pr-approval-policy.mjs";
import {normalizePrForm} from "./purchase-requisition-data.mjs";
import {prRefreshItemsFromOrder} from "./purchase-requisition-live";
import {validateOrderApprovalPdfCertificate} from "./order-approval-pdf-policy.mjs";
import {directPageAccessLevel} from "./order-action-auth";
import {REVIEW_SIGN_ERRORS} from "./orders-review-sign-policy.mjs";

const errors={
 pr_saved_required:[409,"Save a numbered Purchase Requisition for one active Request Products order first."],
 approver_access_required:[409,"Each configured approver must have Edit access to Purchase Requisition Approvals and All-scope Operations Orders View / Export permissions."],
 invalid_document:[409,"This saved document is too large or invalid for the approval pilot."],
 ...REVIEW_SIGN_ERRORS,
};
export async function verifyPrApprovalAccess(account){
 if(!prApprovalAccess(account))return false;
 try{return await rpc("erp_pr_approval_access_v1",{p_actor:signatureMemberId(account)})===true;}catch{return false;}
}
async function prCall(account,number,operation,params={}){
 if(!validPrNumber(number)||!prApprovalAccess(account,["submit","decide"].includes(operation)))throw prApprovalError("Purchase Requisition Approvals access denied.",403);
 const actor=signatureMemberId(account),name=String(account.name||account.username||"").trim().slice(0,160);
 if(!name)throw prApprovalError("Account identity unavailable.",403);
 let result;
 try{result=await rpc("erp_pr_approval_v1",{p_number:number,p_actor:actor,p_actor_name:name,p_operation:operation,
  p_request:params.id??null,p_revision:params.revision??null,p_signature:params.signature??null,p_decision:params.decision??null,
  p_reason:params.reason??null,p_confirmed:params.confirmed===true});}
 catch{throw prApprovalError("PR approval service unavailable. Check the Phase 8 SQL installation.",503);}
 if(result?.ok!==true){const [status,message]=errors[result?.code]||[403,"Purchase Requisition Approval unavailable or outside your access."];throw prApprovalError(message,status);}
 return result;
}
// A saved PR may be stale after a source order/product change. Check the
// actual existing PR refresh logic before submitting, signing or certifying.
// The SQL revision binds this exact saved form AND the live order material;
// the mutation repeats the revision comparison under the source/PR lock.
async function documentFresh(account,document){
 if(!document||!Array.isArray(document.source?.items)||!document.form)return false;
 if(document.source.items.some(row=>typeof row.id==="number"&&!Number.isSafeInteger(row.id)))return false;
 const ids=document.source.items.map(row=>String(row.id));
 if(!ids.length||ids.length>500||ids.some(id=>!/^\d+$/.test(id)))return false;
 try{
  const form=normalizePrForm(document.form);
  const current=await prRefreshItemsFromOrder(ids,form,account);
  // Match source-linked rows by identity regardless of retrieval order.
  // The signed revision and PDF still retain the exact saved row order.
  const comparable=f=>({...f,items:[
   ...f.items.filter(x=>!x.manual).sort((a,b)=>a.sourceRowId.localeCompare(b.sourceRowId)),
   ...f.items.filter(x=>x.manual),
  ]});
  return JSON.stringify(comparable(form))===JSON.stringify(comparable(normalizePrForm(current)));
 }catch{return false;}
}
export async function getPrApproval(account,number){
 const data=await prCall(account,number,"read");
 const fresh=await documentFresh(account,data.document);
 const r=data.request;
 const sourceIds=data.document.source.items.map(row=>String(row.id));
 return {ok:true,number,editHref:"/next/operations-orders/purchase-requisition?ids="+sourceIds.map(encodeURIComponent).join(","),prNumber:String(data.document.form.prNumber),currentRevision:data.currentRevision,
  ruleEnabled:data.ruleEnabled===true,fresh,canSubmit:fresh&&data.canSubmit===true,canAct:fresh&&data.canAct===true,
  signatureVersion:data.signatureVersion??null,
  request:r?{id:r.id,mode:r.mode,status:!fresh&&["pending","approved"].includes(r.status)?"reapproval_required":r.effectiveStatus||r.status,cycle:r.cycle,approvedCount:r.approvedCount,requiredCount:r.requiredCount,
   verifiedCurrentApproval:fresh&&r.verifiedCurrentApproval===true,
   assignments:(r.assignments||[]).map(x=>({ordinal:x.ordinal,label:x.label,stageStatus:x.stageStatus})),
   decisions:(r.decisions||[]).map(x=>({id:x.id,actorName:x.actorName,decision:x.decision,reason:x.reason,decidedAt:x.decidedAt}))}:null};
}
export async function changePrApproval(account,input){
 const current=await prCall(account,input.number,"read");
 if(current.currentRevision!==input.revision||(current.request?.id??null)!==input.id||
   !await documentFresh(account,current.document))throw prApprovalError("The saved document or order has changed. Reopen and save the current PR before continuing.",409);
 await prCall(account,input.number,input.operation,input);
 // Transaction already succeeded; next read can be refreshed separately.
 return {ok:true};
}
export async function prApprovalDocument(account,{number,download,revision}){
 const data=download==="certificate"?await prCall(account,number,"certificate",{revision}):await prCall(account,number,"read");
 if(download==="preview"&&data.currentRevision!==revision)throw prApprovalError("This version has changed. Refresh the approval page.",409);
 if(!await documentFresh(account,data.document))throw prApprovalError("Order data has changed; save the current requisition first.",409);
 const form=normalizePrForm(data.document.form);
 const certificate=download==="certificate"?validateOrderApprovalPdfCertificate(data.certificate,{p_number:number,p_action:PR_APPROVAL_ACTION}):null;
 if(download==="certificate"&&(!certificate||certificate.revision!==revision))throw prApprovalError("Current electronic approval could not be verified.",409);
 return {form,certificate};
}
export async function checkPrCenterSource(account,request,source){
 if(!source||!prApprovalAccess(account)||!directPageAccessLevel(account,["Requested Orders","Operations Orders"]))return null;
 try{const result=await prCall(account,source.number,"center",{id:request.id});return {...source,stale:result.stale===true};}
 catch{return null;}
}
