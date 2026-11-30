import "server-only";
import {rpc,select} from "./supabase-rest";
import {getNotificationPreferences,isQuietHour} from "./notification-preferences";
import {saveNotificationForMember} from "./notifications-data";
import {sendPushToMember} from "./push-notifications";
import {sendNotificationEmail} from "./notification-email";
import {validApprovalNoticeClaim,validApprovalNotice} from "./approval-notification-policy.mjs";

const call=(name,args={})=>rpc("erp_approval_notification_"+name+"_v1",args,{profileName:"approvals.notifications."+name});
const finish=(claim,outcome)=>call("finish",{p_id:claim.id,p_token:claim.lease_token,p_outcome:outcome});
const current=claim=>call("current",{p_id:claim.id,p_token:claim.lease_token});
const skippedMissing=error=>Number(error?.status)===404||/PGRST202|schema cache|Could not find the function/i.test(String(error?.message||""));
async function deliver(claim){
 let outcome="retry";
 try{
  let notice=await current(claim);
  if(!validApprovalNotice(notice,claim)){outcome=notice?.defer===true?"defer":"skipped";return await finish(claim,outcome)===true?outcome:"deferred";}
  // Phase 13 channels are a separate opt-in. The existing preferences still
  // supply quiet hours; no stored preferences for Other or other categories change.
  const {settings}=await getNotificationPreferences(notice.recipient);
  if(claim.channel!=="in_app"&&isQuietHour(settings)){outcome="defer";return await finish(claim,outcome)===true?outcome:"deferred";}
  let target;
  if(claim.channel==="email"){
   const rows=await select(process.env.SUPABASE_TEAM_MEMBERS_TABLE||"team_members",{select:"id,name,email",id:"eq."+notice.recipient,limit:"1"},{profileName:"approvals.notifications.recipient"});
   target=rows?.[0];
   if(!target?.email){outcome="skipped";return await finish(claim,outcome)===true?outcome:"deferred";}
  }
  // Recheck eligibility after preference and recipient reads, just before a
  // provider call. Never use a client-selected destination or reconstructed record.
  const fresh=await current(claim);
  if(!validApprovalNotice(fresh,claim)||fresh.recipient!==notice.recipient){outcome=fresh?.defer===true?"defer":"skipped";return await finish(claim,outcome)===true?outcome:"deferred";}
  notice=fresh;
  const stableId="approval:"+claim.id;
  const notif={id:stableId,type:"approval",title:notice.title,body:notice.body,url:notice.url,ts:Date.parse(notice.createdAt),read:false};
  if(claim.channel==="in_app"){
   // "approval" is presented as its own feed type by the generic renderer.
   // The existing writer maps unknown categories to Other for preference checks;
   // override only this call's in-memory snapshot after the explicit SQL check.
   const localSettings={...settings,channels:{...settings.channels,other:{...settings.channels.other,in_app:true}}};
   outcome=await saveNotificationForMember(notice.recipient,notif,{settings:localSettings})?"sent":"retry";
  }else if(claim.channel==="push"){
   const result=await sendPushToMember(notice.recipient,{title:notif.title,body:notif.body,url:notif.url,tag:"erp-"+stableId});
   outcome=result?.ok&&Number(result.sent)>0?"sent":result?.error==="No subscriptions"||result?.expired?"skipped":"retry";
  }else{
   const result=await sendNotificationEmail({to:target.email,name:target.name,id:stableId,title:notif.title,body:notif.body,url:notif.url,category:"Approvals"});
   outcome=result?.ok?"sent":result?.skipped?"skipped":"retry";
  }
 }catch{ /* The private outbox will retry only this channel. Never log recipients or payloads. */ }
 try{return await finish(claim,outcome)===true?outcome:"deferred";}catch{return "deferred";}
}
export async function runApprovalNotificationCycle(){
 // Use only the existing CRON_SECRET-protected route; this is never called by
 // a public feed refresh or a user-controlled approval action.
 let plan;
 try{plan=await call("plan");}catch(error){if(skippedMissing(error))return {installed:false};throw error;}
 if(plan?.ok!==true)throw new Error("Approval notification planner unavailable");
 const claims=await call("claim",{p_limit:4});
 if(!Array.isArray(claims)||claims.length>4||claims.some(row=>!validApprovalNoticeClaim(row)))throw new Error("Invalid approval notification lease");
 const counts={sent:0,skipped:0,retry:0,defer:0,deferred:0};
 for(let i=0;i<claims.length;i+=2){
  const outcomes=await Promise.all(claims.slice(i,i+2).map(deliver));
  for(const outcome of outcomes)counts[outcome]++;
 }
 return {installed:true,created:Number(plan.created)||0,scanned:Number(plan.scanned)||0,claimed:claims.length,...counts};
}
