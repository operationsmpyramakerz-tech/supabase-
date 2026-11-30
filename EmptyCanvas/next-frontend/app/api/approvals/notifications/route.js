import {NextResponse} from "next/server";
import {getDirectAccountGate} from "../../../../lib/products-auth";
import {readReviewSignRequest} from "../../../../lib/orders-review-sign-policy.mjs";
import {approvalNotificationAccess,approvalNotificationError,parseApprovalNotificationInput} from "../../../../lib/approval-notification-policy.mjs";
import {getApprovalNotificationSettings,saveApprovalNotificationSettings} from "../../../../lib/approval-notification-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
const respond=(data,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff"}});
async function auth(write=false){
 const gate=await getDirectAccountGate([]);
 if(!gate.ok||!gate.account)throw approvalNotificationError("Authentication required.",gate.status||401);
 if(!approvalNotificationAccess(gate.account,write))throw approvalNotificationError("Approval Notifications access denied.",403);
 return gate.account;
}
function failed(error){const known=error?.approvalNotificationPublic||error?.reviewSignPublic;return respond({ok:false,error:known?error.message:"Approval notification settings unavailable."},known?error.status:503);}
export async function GET(){try{return respond(await getApprovalNotificationSettings(await auth()));}catch(error){return failed(error);}}
export async function POST(request){
 try{const account=await auth(true),input=parseApprovalNotificationInput(await readReviewSignRequest(request));return respond(await saveApprovalNotificationSettings(account,input));}
 catch(error){return failed(error);}
}
