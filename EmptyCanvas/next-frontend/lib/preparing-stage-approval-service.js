import "server-only";
import {rpc,assertPrivateStorageBucket,createSignedDownloadUrl} from "./supabase-rest";
import {signatureMemberId} from "./signature-image-policy.mjs";
import {stageApprovalAccess,stageApprovalError,STAGE_LABELS,STAGE_APPROVAL_ACTION,stageApprovalDocument,validStageApprovalProject,validApprovalStage} from "./preparing-stage-approval-policy.mjs";
import {validateOrderApprovalPdfCertificate} from "./order-approval-pdf-policy.mjs";
import {directPageAccessLevel} from "./order-action-auth";
import {REVIEW_SIGN_ERRORS} from "./orders-review-sign-policy.mjs";
const errors={
 stage_closure_required:[409,"Close this stage and upload its signed documents first."],
 approver_access_required:[409,"All assigned approvers need Edit access to Project Stage Approvals, Projects Preparing access and All-scope rights for this stage."],
 invalid_document:[409,"This saved stage closure is too large or invalid for the pilot."],
 ...REVIEW_SIGN_ERRORS,
};
export async function verifyStageApprovalAccess(account,stage){
 if(!stageApprovalAccess(account,stage))return false;
 try{return await rpc("erp_preparing_stage_approval_access_v1",{p_actor:signatureMemberId(account),p_stage:stage})===true;}catch{return false;}
}
export async function stageApprovalStages(account){
 // No RPC for an ordinary existing user. Missing migration => hidden links.
 const result=await Promise.all(Object.keys(STAGE_LABELS).map(async stage=>[stage,await verifyStageApprovalAccess(account,stage)]));
 return Object.fromEntries(result);
}
async function stageCall(account,projectId,stage,operation,params={}){
 if(!validStageApprovalProject(projectId)||!validApprovalStage(stage)||!stageApprovalAccess(account,stage,["submit","decide"].includes(operation)))throw stageApprovalError("Project Stage Approvals access denied.",403);
 const name=String(account.name||account.username||"").trim().slice(0,160);
 if(!name)throw stageApprovalError("Account identity unavailable.",403);
 let result;
 try{result=await rpc("erp_preparing_stage_approval_v1",{p_project:projectId,p_stage:stage,p_actor:signatureMemberId(account),p_actor_name:name,p_operation:operation,
  p_request:params.id??null,p_revision:params.revision??null,p_signature:params.signature??null,p_decision:params.decision??null,p_reason:params.reason??null,p_confirmed:params.confirmed===true});}
 catch{throw stageApprovalError("Project Stage Approval unavailable. Check Phase 10 SQL installation.",503);}
 if(result?.ok!==true){const [status,message]=errors[result?.code]||[403,"Stage approval not found or outside your access."];throw stageApprovalError(message,status);}
 return result;
}
function checkedDocument(data,projectId,stage){
 const document=stageApprovalDocument(data.document,projectId,stage);
 if(!document)throw stageApprovalError("The saved closure documents are incomplete or cannot be verified.",409);
 return document;
}
export async function getStageApproval(account,projectId,stage){
 const data=await stageCall(account,projectId,stage,"read"),r=data.request,document=checkedDocument(data,projectId,stage);
 return {ok:true,document,currentRevision:data.currentRevision,ruleEnabled:data.ruleEnabled===true,canSubmit:data.canSubmit===true,canAct:data.canAct===true,signatureVersion:data.signatureVersion??null,
  request:r?{id:r.id,mode:r.mode,status:r.effectiveStatus||r.status,cycle:r.cycle,approvedCount:r.approvedCount,requiredCount:r.requiredCount,verifiedCurrentApproval:r.verifiedCurrentApproval===true,
   assignments:(r.assignments||[]).map(x=>({ordinal:x.ordinal,label:x.label,stageStatus:x.stageStatus})),
   decisions:(r.decisions||[]).map(x=>({id:x.id,actorName:x.actorName,decision:x.decision,reason:x.reason,decidedAt:x.decidedAt}))}:null};
}
export async function changeStageApproval(account,input){
 const current=await stageCall(account,input.projectId,input.stage,"read");
 if(current.currentRevision!==input.revision||(current.request?.id??null)!==input.id)throw stageApprovalError("The saved closure changed. Review the current record.",409);
 checkedDocument(current,input.projectId,input.stage);
 await stageCall(account,input.projectId,input.stage,input.operation,input);
 return {ok:true};
}
export async function stageApprovalDownload(account,query){
 const {projectId,stage,download,revision,index}=query;
 const data=download==="certificate"?await stageCall(account,projectId,stage,"certificate",{revision}):await stageCall(account,projectId,stage,"read");
 if(download!=="certificate"&&data.currentRevision!==revision)throw stageApprovalError("The saved closure has changed. Refresh and review again.",409);
 const document=checkedDocument(data,projectId,stage);
 if(download==="evidence"){
  const file=data.document.documents[index];
  if(!file)throw stageApprovalError("Document not found.",404);
  // Resolve the exact reviewed private reference, never a path from the client.
  await assertPrivateStorageBucket("preparing-stage-documents");
  const {signedUrl}=await createSignedDownloadUrl(file.path,{bucketName:"preparing-stage-documents",expiresIn:60});
  const res=await fetch(signedUrl,{cache:"no-store",redirect:"error"});
  if(!res.ok||!res.body)throw stageApprovalError("Unable to open the saved evidence file.",409);
  // A file from the original closure should match recorded metadata.
  const reader=res.body.getReader(),chunks=[];let count=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;count+=value.length;if(count>file.size)throw stageApprovalError("Evidence file no longer matches the saved record.",409);chunks.push(Buffer.from(value));}}
  finally{await reader.cancel().catch(()=>{});}
  if(count!==file.size)throw stageApprovalError("Evidence file no longer matches the saved record.",409);
  return {bytes:Buffer.concat(chunks),mime:file.mime,filename:"Stage-Evidence-"+(index+1)+"."+({"image/jpeg":"jpg","image/png":"png","image/webp":"webp","application/pdf":"pdf"}[file.mime])};
 }
 let certificate=null;
 if(download==="certificate"){
  try{certificate=validateOrderApprovalPdfCertificate(data.certificate,{p_number:projectId+":"+stage,p_action:STAGE_APPROVAL_ACTION});}catch{}
  if(!certificate||certificate.revision!==revision)throw stageApprovalError("Current stage approval could not be verified.",409);
 }
 const {default:renderer}=await import("./preparing-stage-approval-pdf.cjs");
 return {bytes:await renderer.renderStageApprovalPdf(document,revision,certificate),mime:"application/pdf",filename:"Stage-Closure-"+stage+"-"+(certificate?"approved":"review")+".pdf"};
}
export async function checkStageApprovalCenterSource(account,request,source){
 if(!source||!stageApprovalAccess(account,source.stage)||!directPageAccessLevel(account,["Projects Preparing"]))return null;
 try{const result=await stageCall(account,source.projectId,source.stage,"center",{id:request.id});return {...source,stale:result.stale===true};}
 catch{return null;}
}
