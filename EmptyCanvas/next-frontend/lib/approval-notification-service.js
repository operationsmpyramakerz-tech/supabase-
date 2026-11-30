import "server-only";
import {rpc} from "./supabase-rest";
import {signatureMemberId} from "./signature-image-policy.mjs";
import {approvalNotificationAccess,approvalNotificationError} from "./approval-notification-policy.mjs";
import {canManageSignatureSettings} from "./approval-settings-policy.mjs";
export async function verifyApprovalNotificationAccess(account){
 if(!approvalNotificationAccess(account))return false;
 try{return await rpc("erp_approval_notification_access_v1",{p_member:signatureMemberId(account)})===true;}catch{return false;}
}
async function call(account,name,args={},write=false){
 if(!approvalNotificationAccess(account,write))throw approvalNotificationError("Approval Notifications access denied.",403);
 let value;
 try{value=await rpc("erp_approval_notification_"+name+"_v1",{p_actor:signatureMemberId(account),...args});}
 catch{throw approvalNotificationError("Approval notification settings unavailable. Check Phase 13 SQL installation.",503);}
 if(value?.ok!==true)throw approvalNotificationError(value?.code==="forbidden"?"Approval Notifications access denied.":"Invalid settings or manager selection.",value?.code==="forbidden"?403:409);
 return value;
}
export async function getApprovalNotificationSettings(account){
 const data=await call(account,"settings");
 // The SQL independently checks the live administrator grant. Require both
 // session and database authorization before returning the restricted directory.
 const canManage=data.canManage===true&&canManageSignatureSettings(account)&&approvalNotificationAccess(account,true);
 return {ok:true,settings:data.settings,canEdit:data.canEdit===true&&approvalNotificationAccess(account,true),canManage,members:canManage?data.members:[],routes:canManage?data.routes:[]};
}
export async function saveApprovalNotificationSettings(account,input){
 if(input.operation==="manager"){
  if(!canManageSignatureSettings(account))throw approvalNotificationError("Manager configuration access denied.",403);
  await call(account,"manager",{p_approver:input.approver,p_manager:input.manager},true);
 }else await call(account,"save",{p_enabled:input.enabled,p_in_app:input.inApp,p_push:input.push,p_email:input.email,p_reminder:input.reminderHours,p_escalation:input.escalationHours,p_share:input.shareEscalation,p_receive:input.receiveEscalation},true);
 return getApprovalNotificationSettings(account);
}
