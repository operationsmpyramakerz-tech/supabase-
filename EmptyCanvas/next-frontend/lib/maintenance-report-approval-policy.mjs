// Explicit pilot only. Existing maintenance access never implies access to electronic
// approvals; the new permission never expands any Maintenance Orders scope.
export const MAINTENANCE_REPORT_APPROVAL_ACTION="orders.maintenance.close";
export const MAINTENANCE_REPORT_APPROVAL_PAGE="maintenance-report-approval";
export const MAINTENANCE_REPORT_APPROVAL_PATH="/next/maintenance-orders/approval";
export const MAINTENANCE_REPORT_APPROVAL_API="/next/api/approvals/maintenance-report";
export const validMaintenanceReportNumber=v=>typeof v==="string"&&/^[1-9][0-9]{0,9}$/.test(v);
const id=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const revision=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export const maintenanceReportApprovalError=(message,status=400)=>Object.assign(new Error(message),{status,maintenanceReportApprovalPublic:true});
export function maintenanceReportApprovalAccess(account,write=false){
 const rows=account?.pageAccess?.pages;
 const grant=account?.featureAccess;
 return grant?.mode==="enforced"&&["orders.maintenance.view","orders.maintenance.details","orders.maintenance.export"].every(key=>
  grant.grants?.[key]?.allowed===true&&grant.grants[key].scope==="all")&&Array.isArray(rows)&&rows.some(p=>
  p?.isEnabled===true&&String(p.pageId??"").trim()&&p.pageKey===MAINTENANCE_REPORT_APPROVAL_PAGE&&p.routePath===MAINTENANCE_REPORT_APPROVAL_PATH&&
  (write?["edit","admin"]:["view","edit","admin"]).includes(p.accessLevel));
}
export function maintenanceReportApprovalSource(row){
 const match=row?.actionKey===MAINTENANCE_REPORT_APPROVAL_ACTION&&typeof row.subjectKey==="string"&&/^maintenance-report:([1-9][0-9]{0,9})$/.exec(row.subjectKey);
 return match?{number:match[1],title:"Maintenance completion",module:"Maintenance Orders",recordLabel:"Report · ORD-"+match[1],href:MAINTENANCE_REPORT_APPROVAL_PATH+"?number="+match[1]}:null;
}
export function parseMaintenanceReportApprovalRead(params){
 if([...params.keys()].some(k=>!["number","download","revision"].includes(k))||
  ["number","download","revision"].some(k=>params.getAll(k).length>1))throw maintenanceReportApprovalError("Invalid maintenance report request.");
 const number=params.get("number"),download=params.get("download"),rev=params.get("revision");
 if(!validMaintenanceReportNumber(number)||
  (download===null?rev!==null:!["preview","certificate"].includes(download)||!revision(rev)))throw maintenanceReportApprovalError("Invalid maintenance report request.");
 return {number,download,revision:rev};
}
export function parseMaintenanceReportApprovalWrite(body){
 if(!body||typeof body!=="object"||Array.isArray(body)||
  Object.keys(body).some(k=>!["number","operation","id","revision","signature","decision","reason","confirmed"].includes(k))||
  !validMaintenanceReportNumber(body.number)||!["submit","decide"].includes(body.operation)||!revision(body.revision)||body.confirmed!==true||
  (body.id!==null&&!id(body.id)))throw maintenanceReportApprovalError("Reload the saved version and confirm the action.");
 if(body.operation==="submit"){
  if(body.signature!=null||body.decision!=null||body.reason!=null)throw maintenanceReportApprovalError("Invalid submission.");
 }else{
  if(!id(body.id)||!["approve","return","reject"].includes(body.decision))throw maintenanceReportApprovalError("Invalid decision.");
  if(body.decision==="approve"){
   if(!id(body.signature)||body.reason!=null)throw maintenanceReportApprovalError("A current registered signature is required.");
  }else if(body.signature!=null||typeof body.reason!=="string"||!body.reason.trim()||body.reason.length>2000)throw maintenanceReportApprovalError("A reason is required (up to 2,000 characters).");
 }
 return {number:body.number,operation:body.operation,id:body.id,revision:body.revision,signature:body.signature??null,decision:body.decision??null,reason:body.reason?.trim()??null,confirmed:true};
}
