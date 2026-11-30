import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as policy from "../lib/approval-notification-policy.mjs";
const {approvalNotificationAccess,parseApprovalNotificationInput,DEFAULT_APPROVAL_NOTIFICATIONS,validApprovalNoticeClaim,validApprovalNotice}=policy;
const source=file=>readFileSync(new URL("../"+file,import.meta.url),"utf8");
const page=(key,path,accessLevel="edit")=>({pageKey:key,routePath:path,pageId:"42",isEnabled:true,accessLevel});
const center=page("approvals-center","/next/approvals"),pilot=page("approval-notifications","/next/approvals/notifications");
const account=(pages=[center,pilot],keys=["account.view","notifications.view","notifications.preferences"])=>({id:"member",name:"Member",pageAccess:{pages},featureAccess:{mode:"enforced",grants:Object.fromEntries(keys.map(key=>[key,{allowed:true,scope:"all"}]))}});
test("explicit notification page and feature opt-in, no inherited role shortcut or scoped grant",()=>{
 assert.equal(approvalNotificationAccess(account(),true),true);
 for(const pages of [[],[center],[pilot],[center,{...pilot,isEnabled:false}],[center,{...pilot,routePath:"/next/account"}]])assert.equal(approvalNotificationAccess(account(pages)),false);
 assert.equal(approvalNotificationAccess(account([center,{...pilot,accessLevel:"view"}]),true),false);
 const a=account();a.featureAccess.grants["notifications.view"].scope="own";assert.equal(approvalNotificationAccess(a),false);
 assert.equal(approvalNotificationAccess({...account(),featureAccess:{mode:"legacy"},admin:true}),false);
});
test("settings input excludes client-selected recipient and rejects invalid timing, channels, or route",()=>{
 const draft={operation:"settings",...DEFAULT_APPROVAL_NOTIFICATIONS,enabled:true};
 assert.equal(parseApprovalNotificationInput(draft).reminderHours,24);
 for(const bad of [{...draft,actor:"other"},{...draft,recipient:"other"},{...draft,inApp:false},{...draft,reminderHours:48},{...draft,escalationHours:10},{...draft,enabled:"true"},{operation:"manager",approver:"member",manager:"member"},{operation:"manager",approver:"../../x",manager:"other"},{operation:"manager",approver:"member",manager:"other",title:"injection"}])assert.throws(()=>parseApprovalNotificationInput(bad));
 assert.equal(parseApprovalNotificationInput({operation:"manager",approver:"member",manager:null}).manager,null);
});
test("server authorizes settings independently of directory and always supplies authenticated actor",async()=>{
 let calls=[];
 const deps={...policy,signatureMemberId:a=>a.id,canManageSignatureSettings:a=>a.manage===true,rpc:async(name,args)=>{calls.push({name,args});if(name.includes("_access_"))return true;return {ok:true,settings:DEFAULT_APPROVAL_NOTIFICATIONS,canEdit:true,canManage:true,members:[{id:"other",name:"Other"}],routes:[{approver:"member",manager:"other"}]};}};
 const src=source("lib/approval-notification-service.js").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 const fn=new Function(...Object.keys(deps),src+";return {verifyApprovalNotificationAccess,getApprovalNotificationSettings,saveApprovalNotificationSettings};")(...Object.values(deps));
 const active=account(),legacy={...active,featureAccess:{mode:"legacy"}};
 assert.equal(await fn.verifyApprovalNotificationAccess(legacy),false);assert.equal(calls.length,0);
 assert.equal(await fn.verifyApprovalNotificationAccess(active),true);
 assert.deepEqual((await fn.getApprovalNotificationSettings(active)).members,[]);
 await assert.rejects(fn.saveApprovalNotificationSettings(active,{operation:"manager",approver:"member",manager:"other"}),{status:403});
 await fn.saveApprovalNotificationSettings({...active,manage:true},{operation:"manager",approver:"member",manager:"other"});
 assert.equal(calls.find(x=>x.name.includes("_manager_")).args.p_actor,"member");
});
const claim={id:"1",lease_token:"11111111-1111-4111-8111-111111111111",channel:"in_app"};
const notice={ok:true,recipient:"member",channel:"in_app",title:"Approval requested",body:"Review your saved request.",url:"/next/approvals",createdAt:"2026-11-30T12:00:00Z"};
function worker({channel="in_app",install=true,quiet=false,stale=false,providerError=false,empty=false}={}){
 const e={...claim,channel},n={...notice,channel};
 let calls=[],checks=0;
 const deps={...policy,
  rpc:async(name,args)=>{
   calls.push({name,args});
   if(name.includes("_plan_")){if(!install)throw Object.assign(new Error("missing"),{status:404});return {ok:true,created:1,scanned:1};}
   if(name.includes("_claim_"))return empty?[]:[e];
   if(name.includes("_current_"))return stale&&++checks>1?{ok:false}:n;
   return true;
  },
  select:async()=>[{id:"member",name:"Member",email:"sample@example.test"}],
  getNotificationPreferences:async()=>({settings:{channels:{other:{in_app:false}}}}),isQuietHour:()=>quiet,
  saveNotificationForMember:async(member,notif,{settings})=>{calls.push({name:"in-app",member,notif,settings});return true;},
  sendPushToMember:async(member,payload)=>{calls.push({name:"push",member,payload});return providerError?{ok:false,error:"provider error"}:{ok:true,sent:1};},
  sendNotificationEmail:async(payload)=>{calls.push({name:"email",payload});return {ok:true};}
 };
 const src=source("lib/approval-notification-worker.js").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 return {calls,run:new Function(...Object.keys(deps),src+";return runApprovalNotificationCycle;")(...Object.values(deps))};
}
test("worker uses separate stable in-app notification, unchanged global settings and exact delivery lease",async()=>{
 const w=worker();const result=await w.run();assert.equal(result.sent,1);
 const send=w.calls.find(c=>c.name==="in-app");assert.equal(send.member,"member");assert.equal(send.notif.type,"approval");assert.equal(send.notif.id,"approval:1");assert.equal(send.settings.channels.other.in_app,true);
 assert.equal(w.calls.at(-1).args.p_outcome,"sent");
 assert.equal(w.calls.filter(x=>x.name.includes("_current_")).length,2);
 assert.equal(validApprovalNoticeClaim({...claim,id:"../"}),false);
 assert.equal(validApprovalNotice({...notice,url:"https://unknown.example"},claim),false);
});
test("no sends on missing SQL, empty queue, stale access or quiet hours; retry isolated channel",async()=>{
 for(const options of [{install:false},{empty:true},{stale:true},{channel:"email",quiet:true}]){
  const w=worker(options);await w.run();assert.ok(!w.calls.some(x=>["in-app","push","email"].includes(x.name)));
  if(options.stale)assert.equal(w.calls.at(-1).args.p_outcome,"skipped");
  if(options.quiet)assert.equal(w.calls.at(-1).args.p_outcome,"defer");
 }
 const w=worker({channel:"push",providerError:true});assert.equal((await w.run()).retry,1);
 assert.equal(w.calls.at(-1).args.p_outcome,"retry");
 const e=worker({channel:"email"});assert.equal((await e.run()).sent,1);assert.equal(e.calls.find(c=>c.name==="email").payload.id,"approval:1");
});
test("only authenticated cron invokes worker after existing workflows and center link remains opt-in",()=>{
 const cron=source("app/api/cron/notifications/route.js");
 assert.ok(cron.indexOf("if (!authorized(request))")<cron.indexOf("await runApprovalNotificationCycle()"));
 assert.ok(cron.indexOf("await runNotificationsScan")<cron.indexOf("await runApprovalNotificationCycle()"));
 assert.ok(!source("app/api/notifications/refresh/route.js").includes("runApprovalNotificationCycle"));
 assert.match(source("components/approvals/ApprovalCenterClient.jsx"),/canOpenNotifications&&<a/);
});
