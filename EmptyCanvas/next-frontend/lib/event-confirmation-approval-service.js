import "server-only";
import {rpc} from "./supabase-rest";
import {signatureMemberId} from "./signature-image-policy.mjs";
import {eventApprovalAccess,eventApprovalError,EVENT_APPROVAL_ACTION,eventApprovalDocument,eventApprovalListItem,validEventApprovalId} from "./event-confirmation-approval-policy.mjs";
import {validateOrderApprovalPdfCertificate} from "./order-approval-pdf-policy.mjs";
import {REVIEW_SIGN_ERRORS} from "./orders-review-sign-policy.mjs";
const errors={
 ...REVIEW_SIGN_ERRORS,
 approver_access_required:[409,"Every configured approver needs Event Requests Edit/Admin page access, Edit on Event Confirmation Approvals, and All-scope View, PDF and Workflow permissions."],
 invalid_document:[409,"The saved event plan is too large or invalid for this pilot."],
 forbidden_or_stale:[409,"This action is unavailable. Refresh the saved plan and check your permissions."],
 revision_changed:[409,"The event plan changed. Review the current version before approving."],
 request_changed:[409,"The approval cycle changed. Refresh the plan."],
 request_closed:[409,"This approval cycle is closed. Refresh the plan."],
};
export async function verifyEventApprovalAccess(account){
 if(!eventApprovalAccess(account,"read"))return false;
 try{return await rpc("erp_event_confirmation_approval_access_v1",{p_actor:signatureMemberId(account),p_operation:"read"})===true;}catch{return false;}
}
async function eventCall(account,eventId,operation,params={}){
 if(!validEventApprovalId(eventId)||!eventApprovalAccess(account,["submit","decide"].includes(operation)?operation:"read"))throw eventApprovalError("Event Confirmation Approvals access denied.",403);
 const name=String(account.name||account.username||"").trim().slice(0,160);
 if(!name)throw eventApprovalError("Account identity unavailable.",403);
 let result;
 try{result=await rpc("erp_event_confirmation_approval_v1",{p_event:eventId,p_actor:signatureMemberId(account),p_actor_name:name,p_operation:operation,
  p_request:params.id??null,p_revision:params.revision??null,p_signature:params.signature??null,p_decision:params.decision??null,p_reason:params.reason??null,p_confirmed:params.confirmed===true});}
 catch{throw eventApprovalError("Event approval service unavailable. Check Phase 12 SQL installation.",503);}
 if(result?.ok!==true){const [status,message]=errors[result?.code]||[404,"Event approval unavailable or outside your access."];throw eventApprovalError(message,status);}
 return result;
}
function checkedDocument(data,eventId){
 const document=eventApprovalDocument(data.document,eventId);
 if(!document)throw eventApprovalError("This saved event plan is incomplete or an unsupported legacy record. Check the original Event Requests details before using the pilot.",409);
 return document;
}
export async function getEventApprovalList(account){
 if(!await verifyEventApprovalAccess(account))throw eventApprovalError("Access denied.",403);
 let raw;
 try{raw=await rpc("erp_event_confirmation_approval_list_v1",{p_actor:signatureMemberId(account)});}catch{throw eventApprovalError("Event list unavailable. Check Phase 12 SQL installation.",503);}
 if(raw?.ok!==true||!Array.isArray(raw.items))throw eventApprovalError("Event list unavailable.",403);
 return {ok:true,items:raw.items.map(eventApprovalListItem).filter(Boolean)};
}
export async function getEventApproval(account,eventId){
 const data=await eventCall(account,eventId,"read"),r=data.request,document=checkedDocument(data,eventId),f=document.fields;
 return {ok:true,document:{name:f.event_name,code:f.event_code,type:f.event_type_custom||f.event_type,organization:f.organization_name,venue:f.venue_name,governorate:f.governorate,start:f.event_start_date,end:f.event_end_date,attendees:f.expected_attendees,total:f.total_cost,working:f.working_cost,transport:f.transport_cost,requester:f.requester_name,projectCount:document.projects.length,marketingCount:document.marketingMaterials.length,venueCount:document.venueRequirements.length},eventStatus:data.eventStatus,currentRevision:data.currentRevision,ruleEnabled:data.ruleEnabled===true,canSubmit:data.canSubmit===true,canAct:data.canAct===true,signatureVersion:data.signatureVersion??null,
  request:r?{id:r.id,mode:r.mode,status:r.effectiveStatus||r.status,cycle:r.cycle,approvedCount:r.approvedCount,requiredCount:r.requiredCount,verifiedCurrentApproval:r.verifiedCurrentApproval===true,
   assignments:(r.assignments||[]).map(x=>({ordinal:x.ordinal,label:x.label,stageStatus:x.stageStatus})),
   decisions:(r.decisions||[]).map(x=>({id:x.id,actorName:x.actorName,decision:x.decision,reason:x.reason,decidedAt:x.decidedAt}))}:null};
}
export async function changeEventApproval(account,input){
 const current=await eventCall(account,input.eventId,"read");
 if(current.currentRevision!==input.revision||(current.request?.id??null)!==input.id)throw eventApprovalError("The saved event plan changed. Review the current plan.",409);
 checkedDocument(current,input.eventId);
 await eventCall(account,input.eventId,input.operation,input);
 return {ok:true};
}
export async function eventApprovalDownload(account,query){
 const {eventId,download,revision}=query;
 const data=download==="certificate"?await eventCall(account,eventId,"certificate",{revision}):await eventCall(account,eventId,"read");
 if(download!=="certificate"&&data.currentRevision!==revision)throw eventApprovalError("The saved event plan changed. Refresh and review it again.",409);
 const document=checkedDocument(data,eventId);
 let certificate=null;
 if(download==="certificate"){
  try{certificate=validateOrderApprovalPdfCertificate(data.certificate,{p_number:eventId,p_action:EVENT_APPROVAL_ACTION});}catch{}
  if(!certificate||certificate.revision!==revision)throw eventApprovalError("Current event approval could not be verified.",409);
 }
 const {default:renderer}=await import("./event-confirmation-approval-pdf.cjs");
 return {bytes:await renderer.renderEventApprovalPdf(document,revision,certificate),filename:"Event-Plan-"+(certificate?"approved":"review")+".pdf"};
}
export async function checkEventApprovalCenterSource(account,request,source){
 if(!source||!eventApprovalAccess(account,"read"))return null;
 try{const result=await eventCall(account,source.eventId,"center",{id:request.id});return {...source,stale:result.stale===true,actionable:result.actionable===true};}catch{return null;}
}
