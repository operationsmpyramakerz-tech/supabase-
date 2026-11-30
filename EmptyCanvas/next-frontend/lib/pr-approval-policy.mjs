// Explicit pilot only. Existing PR access never implies access to electronic
// approvals; the new permission never expands any Operations Orders scope.
export const PR_APPROVAL_ACTION="orders.operations.purchase_requisition";
export const PR_APPROVAL_PAGE="pr-electronic-approval";
export const PR_APPROVAL_PATH="/next/operations-orders/purchase-requisition/approval";
export const PR_APPROVAL_API="/next/api/approvals/purchase-requisition";
export const validPrNumber=v=>typeof v==="string"&&/^[1-9][0-9]{0,9}$/.test(v);
const id=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const revision=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export const prApprovalError=(message,status=400)=>Object.assign(new Error(message),{status,prApprovalPublic:true});
export function prApprovalAccess(account,write=false){
 const rows=account?.pageAccess?.pages;
 const grant=account?.featureAccess;
 return grant?.mode==="enforced"&&["orders.operations.view","orders.operations.export"].every(key=>
  grant.grants?.[key]?.allowed===true&&grant.grants[key].scope==="all")&&Array.isArray(rows)&&rows.some(p=>
  p?.isEnabled===true&&String(p.pageId??"").trim()&&p.pageKey===PR_APPROVAL_PAGE&&p.routePath===PR_APPROVAL_PATH&&
  (write?["edit","admin"]:["view","edit","admin"]).includes(p.accessLevel));
}
export function prApprovalSource(row){
 const match=row?.actionKey===PR_APPROVAL_ACTION&&typeof row.subjectKey==="string"&&/^pr:([1-9][0-9]{0,9})$/.exec(row.subjectKey);
 return match?{number:match[1],title:"Purchase Requisition",module:"Operations Orders",recordLabel:"PR · ORD-"+match[1],href:PR_APPROVAL_PATH+"?number="+match[1]}:null;
}
export function parsePrApprovalRead(params){
 if([...params.keys()].some(k=>!["number","download","revision"].includes(k))||
  ["number","download","revision"].some(k=>params.getAll(k).length>1))throw prApprovalError("Invalid PR request.");
 const number=params.get("number"),download=params.get("download"),rev=params.get("revision");
 if(!validPrNumber(number)||
  (download===null?rev!==null:!["preview","certificate"].includes(download)||!revision(rev)))throw prApprovalError("Invalid PR request.");
 return {number,download,revision:rev};
}
export function parsePrApprovalWrite(body){
 if(!body||typeof body!=="object"||Array.isArray(body)||
  Object.keys(body).some(k=>!["number","operation","id","revision","signature","decision","reason","confirmed"].includes(k))||
  !validPrNumber(body.number)||!["submit","decide"].includes(body.operation)||!revision(body.revision)||body.confirmed!==true||
  (body.id!==null&&!id(body.id)))throw prApprovalError("Reload the saved version and confirm the action.");
 if(body.operation==="submit"){
  if(body.signature!=null||body.decision!=null||body.reason!=null)throw prApprovalError("Invalid submission.");
 }else{
  if(!id(body.id)||!["approve","return","reject"].includes(body.decision))throw prApprovalError("Invalid decision.");
  if(body.decision==="approve"){
   if(!id(body.signature)||body.reason!=null)throw prApprovalError("A current registered signature is required.");
  }else if(body.signature!=null||typeof body.reason!=="string"||!body.reason.trim()||body.reason.length>2000)throw prApprovalError("A reason is required (up to 2,000 characters).");
 }
 return {number:body.number,operation:body.operation,id:body.id,revision:body.revision,signature:body.signature??null,decision:body.decision??null,reason:body.reason?.trim()??null,confirmed:true};
}
