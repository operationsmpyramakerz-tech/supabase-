import "server-only";
import {rpc,getSupabaseConfig} from "./supabase-rest";
import {signatureMemberId} from "./signature-image-policy.mjs";
import {settlementApprovalAccess,settlementApprovalError,SETTLEMENT_APPROVAL_ACTION,settlementApprovalDocument,settlementListItem,validSettlementExpenseId} from "./expense-settlement-approval-policy.mjs";
import {validateOrderApprovalPdfCertificate} from "./order-approval-pdf-policy.mjs";
import {REVIEW_SIGN_ERRORS} from "./orders-review-sign-policy.mjs";
const errors={
 approver_access_required:[409,"Every configured approver needs Edit on Expense Settlement Approvals and appropriate All-scope Expenses access (Expenses Users View/Export for another employee's settlement)."],
 invalid_document:[409,"The saved settlement is too large or invalid for this pilot."],
 ...REVIEW_SIGN_ERRORS,
};
const anyAccess=(account,write)=>settlementApprovalAccess(account,"own",write)||settlementApprovalAccess(account,"review",write);
export async function verifySettlementApprovalAccess(account,role){
 if(!settlementApprovalAccess(account,role))return false;
 try{return await rpc("erp_expense_settlement_approval_access_v1",{p_actor:signatureMemberId(account),p_role:role})===true;}catch{return false;}
}
async function settlementCall(account,expenseId,operation,params={}){
 if(!validSettlementExpenseId(expenseId)||!anyAccess(account,["submit","decide"].includes(operation)))throw settlementApprovalError("Expense Settlement Approvals access denied.",403);
 const name=String(account.name||account.username||"").trim().slice(0,160);
 if(!name)throw settlementApprovalError("Account identity unavailable.",403);
 let result;
 try{result=await rpc("erp_expense_settlement_approval_v1",{p_expense:expenseId,p_actor:signatureMemberId(account),p_actor_name:name,p_operation:operation,
  p_request:params.id??null,p_revision:params.revision??null,p_signature:params.signature??null,p_decision:params.decision??null,p_reason:params.reason??null,p_confirmed:params.confirmed===true});}
 catch{throw settlementApprovalError("Settlement approval service unavailable. Check Phase 11 SQL installation.",503);}
 if(result?.ok!==true){const [status,message]=errors[result?.code]||[404,"Settlement approval unavailable or outside your access."];throw settlementApprovalError(message,status);}
 return result;
}
function checkedDocument(data,expenseId){
 const projected=settlementApprovalDocument(data.document,expenseId,getSupabaseConfig());
 if(!projected)throw settlementApprovalError("This saved settlement or its evidence is incomplete or unsupported. Review the original Expenses record. Legacy external attachment links are not supported by this pilot.",409);
 return projected;
}
export async function getSettlementApprovalList(account){
 if(!await verifySettlementApprovalAccess(account,"own"))throw settlementApprovalError("Access denied.",403);
 let raw;
 try{raw=await rpc("erp_expense_settlement_approval_list_v1",{p_actor:signatureMemberId(account)});}catch{throw settlementApprovalError("Settlement list unavailable. Check Phase 11 SQL installation.",503);}
 if(raw?.ok!==true||!Array.isArray(raw.items))throw settlementApprovalError("Settlement list unavailable.",403);
 return {ok:true,items:raw.items.map(settlementListItem).filter(Boolean)};
}
export async function getSettlementApproval(account,expenseId){
 const data=await settlementCall(account,expenseId,"read"),r=data.request,{document}=checkedDocument(data,expenseId);
 return {ok:true,document,currentRevision:data.currentRevision,ruleEnabled:data.ruleEnabled===true,canSubmit:data.canSubmit===true,canAct:data.canAct===true,signatureVersion:data.signatureVersion??null,
  request:r?{id:r.id,mode:r.mode,status:r.effectiveStatus||r.status,cycle:r.cycle,approvedCount:r.approvedCount,requiredCount:r.requiredCount,verifiedCurrentApproval:r.verifiedCurrentApproval===true,
   assignments:(r.assignments||[]).map(x=>({ordinal:x.ordinal,label:x.label,stageStatus:x.stageStatus})),
   decisions:(r.decisions||[]).map(x=>({id:x.id,actorName:x.actorName,decision:x.decision,reason:x.reason,decidedAt:x.decidedAt}))}:null};
}
export async function changeSettlementApproval(account,input){
 const current=await settlementCall(account,input.expenseId,"read");
 if(current.currentRevision!==input.revision||(current.request?.id??null)!==input.id)throw settlementApprovalError("The saved settlement changed. Review the current receipt.",409);
 checkedDocument(current,input.expenseId);
 await settlementCall(account,input.expenseId,input.operation,input);
 return {ok:true};
}
export async function settlementApprovalDownload(account,query){
 const {expenseId,download,revision,index}=query;
 const data=download==="certificate"?await settlementCall(account,expenseId,"certificate",{revision}):await settlementCall(account,expenseId,"read");
 if(download!=="certificate"&&data.currentRevision!==revision)throw settlementApprovalError("The saved settlement changed. Refresh and review it again.",409);
 const {document,refs}=checkedDocument(data,expenseId);
 if(download==="evidence"){
  const ref=refs[index];if(!ref)throw settlementApprovalError("Receipt not found.",404);
  // Only redirect to the verified existing ERP storage location; never request an
  // arbitrary external URL, create a public capability, or return a service key.
  return {evidenceUrl:ref.url};
 }
 let certificate=null;
 if(download==="certificate"){
  try{certificate=validateOrderApprovalPdfCertificate(data.certificate,{p_number:expenseId,p_action:SETTLEMENT_APPROVAL_ACTION});}catch{}
  if(!certificate||certificate.revision!==revision)throw settlementApprovalError("Current settlement approval could not be verified.",409);
 }
 const {default:renderer}=await import("./expense-settlement-approval-pdf.cjs");
 return {bytes:await renderer.renderSettlementApprovalPdf(document,revision,certificate),filename:"Expense-Settlement-"+(certificate?"approved":"review")+".pdf"};
}
export async function checkSettlementApprovalCenterSource(account,request,source){
 if(!source||!anyAccess(account,false))return null;
 try{const result=await settlementCall(account,source.expenseId,"center",{id:request.id});return {...source,stale:result.stale===true};}catch{return null;}
}
