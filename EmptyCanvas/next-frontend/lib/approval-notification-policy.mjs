export const APPROVAL_NOTIFICATION_PAGE="approval-notifications";
export const APPROVAL_NOTIFICATION_PATH="/next/approvals/notifications";
export const APPROVAL_NOTIFICATION_API="/next/api/approvals/notifications";
export const DEFAULT_APPROVAL_NOTIFICATIONS=Object.freeze({enabled:false,inApp:true,push:false,email:false,reminderHours:24,escalationHours:48,shareEscalation:false,receiveEscalation:false});
const settingsKeys=Object.keys(DEFAULT_APPROVAL_NOTIFICATIONS);
const boolKeys=settingsKeys.filter(k=>typeof DEFAULT_APPROVAL_NOTIFICATIONS[k]==="boolean");
const member=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const id=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const token=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const channels=["in_app","push","email"];
export const approvalNotificationError=(message,status=400)=>Object.assign(new Error(message),{status,approvalNotificationPublic:true});
export function approvalNotificationAccess(account,write=false){
 const rows=account?.pageAccess?.pages,features=account?.featureAccess;
 if(!Array.isArray(rows)||features?.mode!=="enforced")return false;
 const page=(key,path,levels)=>rows.some(p=>p?.isEnabled===true&&String(p.pageId??"").trim()&&p.pageKey===key&&p.routePath===path&&levels.includes(p.accessLevel));
 return ["account.view","notifications.view","notifications.preferences"].every(k=>features.grants?.[k]?.allowed===true&&features.grants[k].scope==="all")&&
  page("approvals-center","/next/approvals",["view","edit","admin"])&&page(APPROVAL_NOTIFICATION_PAGE,APPROVAL_NOTIFICATION_PATH,write?["edit","admin"]:["view","edit","admin"]);
}
export function parseApprovalNotificationInput(body){
 if(!body||typeof body!=="object"||Array.isArray(body))throw approvalNotificationError("Invalid notification settings.");
 if(body.operation==="manager"){
  if(Object.keys(body).some(k=>!["operation","approver","manager"].includes(k))||!member(body.approver)||(body.manager!==null&&!member(body.manager))||body.approver===body.manager)
   throw approvalNotificationError("Choose a different eligible manager.");
  return {operation:"manager",approver:body.approver,manager:body.manager};
 }
 if(body.operation!=="settings"||Object.keys(body).some(k=>!["operation",...settingsKeys].includes(k))||
  boolKeys.some(k=>typeof body[k]!=="boolean")||![12,24,48].includes(body.reminderHours)||![24,48,72,96].includes(body.escalationHours)||
  body.escalationHours<=body.reminderHours||(body.enabled&&!body.inApp&&!body.push&&!body.email))throw approvalNotificationError("Choose delivery channels and an escalation time greater than the reminder time.");
 return {operation:"settings",...Object.fromEntries(settingsKeys.map(k=>[k,body[k]]))};
}
export function validApprovalNoticeClaim(row){
 return row&&id(row.id)&&token(row.lease_token)&&channels.includes(row.channel);
}
export function validApprovalNotice(row,claim){
 return row?.ok===true&&member(row.recipient)&&row.channel===claim.channel&&typeof row.title==="string"&&row.title.length>0&&row.title.length<=160&&
  typeof row.body==="string"&&row.body.length>0&&row.body.length<=600&&["/next/approvals",APPROVAL_NOTIFICATION_PATH].includes(row.url)&&Number.isFinite(Date.parse(row.createdAt));
}
