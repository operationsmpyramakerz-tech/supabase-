import {NextResponse} from "next/server";
import {getDirectAccountGate} from "../../../../lib/products-auth";
import {readReviewSignRequest} from "../../../../lib/orders-review-sign-policy.mjs";
import {parseEventApprovalRead,parseEventApprovalWrite,eventApprovalError} from "../../../../lib/event-confirmation-approval-policy.mjs";
import {getEventApproval,changeEventApproval,eventApprovalDownload} from "../../../../lib/event-confirmation-approval-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
export const maxDuration=60;
const headers={"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const respond=(data,status=200)=>NextResponse.json(data,{status,headers});
async function auth(){
 const gate=await getDirectAccountGate(["Event Requests"]);
 if(!gate.ok||!gate.account)throw eventApprovalError("Access denied.",gate.status||403);
 return gate.account;
}
function failed(error){const known=error?.eventApprovalPublic||error?.reviewSignPublic;return respond({ok:false,error:known?error.message:"Event approval unavailable. Refresh and try again."},known?error.status:503);}
export async function GET(request){
 try{
  const account=await auth(),query=parseEventApprovalRead(new URL(request.url).searchParams);
  if(!query.download)return respond(await getEventApproval(account,query.eventId));
  const result=await eventApprovalDownload(account,query);
  return new Response(result.bytes,{headers:{...headers,"Content-Type":"application/pdf","Content-Disposition":'attachment; filename="'+result.filename+'"'}});
 }catch(error){return failed(error);}
}
export async function POST(request){
 try{
  const account=await auth(),input=parseEventApprovalWrite(await readReviewSignRequest(request));
  return respond(await changeEventApproval(account,input));
 }catch(error){return failed(error);}
}
