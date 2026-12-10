// Narrow, module-specific input contract. Browser cannot supply an owner,
// actor, document snapshot or workflow, or choose a different source table.
export const REVIEW_SIGN_ACTIONS=Object.freeze({
  requestproducts:"orders.review.request_products",
  withdrawproducts:"orders.review.withdraw_products",
  requestmaintenance:"orders.review.request_maintenance",
});
export function requiresSignedOrderReview(action) {
  return action === REVIEW_SIGN_ACTIONS.withdrawproducts || action === REVIEW_SIGN_ACTIONS.requestmaintenance;
}
export function reviewSignTarget(orderType,orderLabel){
  const action=REVIEW_SIGN_ACTIONS[String(orderType??"").toLowerCase().replace(/[^a-z]/g,"")];
  const number=/^ORD-([1-9][0-9]{0,9})$/i.exec(String(orderLabel??""))?.[1];
  return action&&number?{action,number}:null;
}
const id=value=>typeof value==="string"&&/^[1-9][0-9]{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n;
const revision=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
export const reviewSignError=(message,status=400)=>Object.assign(new Error(message),{reviewSignPublic:true,status});
export function parseReviewSignInput(raw,operation="read"){
  const allowed=operation==="read"?["action","number","id","surface"]:["action","number","id","surface","operation","revision","signature","decision","reason","confirmed"];
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!allowed.includes(k))||
     !Object.values(REVIEW_SIGN_ACTIONS).includes(raw.action)||typeof raw.number!=="string"||!/^[1-9][0-9]{0,9}$/.test(raw.number)||
     !["review","center"].includes(raw.surface)||(raw.id!=null&&!id(raw.id)))throw reviewSignError("Invalid order approval request.");
  const target={p_number:raw.number,p_action:raw.action,p_operation:operation,p_request:raw.id??null,
    p_revision:null,p_signature:null,p_decision:null,p_reason:null,p_confirmed:false};
  if(operation==="read")return target;
  // A required-review preview has no persisted cycle until Confirm. Only
  // these order types may send an explicit null first-decision identifier.
  const firstDecision=operation==="decide" && requiresSignedOrderReview(raw.action) && raw.id===null;
  if(!["decide","resubmit"].includes(operation)||(!id(raw.id)&&!firstDecision)||!revision(raw.revision)||raw.confirmed!==true)
    throw reviewSignError("Open the current order and confirm the action.");
  target.p_revision=raw.revision;target.p_confirmed=true;
  if(operation==="resubmit"){
    if(raw.decision!=null||raw.signature!=null||raw.reason!=null)throw reviewSignError("Invalid resubmission.");
    return target;
  }
  if(!["approve","return","reject"].includes(raw.decision))throw reviewSignError("Invalid approval decision.");
  target.p_decision=raw.decision;
  if(raw.decision==="approve"){
    if(!id(raw.signature)||raw.reason!=null)throw reviewSignError("Register a signature before approving.");
    target.p_signature=raw.signature;
  }else{
    if(raw.signature!=null||typeof raw.reason!=="string"||raw.reason.trim().length<1||raw.reason.trim().length>2000)throw reviewSignError("A reason is required (up to 2,000 characters).");
    target.p_reason=raw.reason.trim();
  }
  return target;
}
export const REVIEW_SIGN_ERRORS=Object.freeze({
  required_review_roster:[409,"Configure assigned approvers in Signature Settings for this order type."],
  invalid_workflow:[409,"The assigned approval workflow is unavailable. Check Signature Settings."],
  invalid_request:[400,"Invalid approval request."],not_found:[404,"Approval request not found or outside your current access."],
  forbidden_or_stale:[409,"This action is not available now. Refresh the order and check your permissions."],
  request_closed:[409,"This approval cycle is closed. Refresh the order."],already_decided:[409,"You already made a decision."],
  waiting_for_previous:[409,"Wait for the previous approval."],confirmation_required:[400,"Confirm the action first."],
  reason_required:[400,"Enter a reason."],signature_required:[409,"Register your signature in Account before approving."],
  signature_changed:[409,"Your signature changed. Refresh and confirm again."],revision_changed:[409,"The order changed. Review the current version before approving."],
  request_changed:[409,"The approval cycle changed. Refresh the order."],
});

// Bound JSON even with chunked uploads; use the same origin policy as Account.
export async function readReviewSignRequest(request,{maxBytes=16384}={}){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")||""))throw reviewSignError("JSON required.",415);
 const site=request.headers.get("sec-fetch-site");
 if(site&&site!=="same-origin"&&site!=="none")throw reviewSignError("Cross-origin request denied.",403);
 const origin=request.headers.get("origin");
 if(origin){
  let url;try{url=new URL(origin);}catch{throw reviewSignError("Invalid origin.",403);}
  const hosts=[new URL(request.url).host,request.headers.get("host"),request.headers.get("x-forwarded-host")].filter(Boolean);
  if(!["http:","https:"].includes(url.protocol)||!hosts.includes(url.host))throw reviewSignError("Cross-origin request denied.",403);
 }
 const max=maxBytes;
 if(Number(request.headers.get("content-length"))>max||!request.body)throw reviewSignError("Invalid request size.",413);
 const reader=request.body.getReader(),chunks=[];
 let count=0;
 try{
  while(true){
   const {value,done}=await reader.read();if(done)break;
   count+=value.byteLength;if(count>max){await reader.cancel().catch(()=>{});throw reviewSignError("Approval request is too large.",413);}
   chunks.push(Buffer.from(value));
  }
 }finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw reviewSignError("Invalid JSON.");}
}
