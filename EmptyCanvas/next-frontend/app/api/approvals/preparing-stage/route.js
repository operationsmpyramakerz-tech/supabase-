import {NextResponse} from "next/server";
import {getDirectAccountGate} from "../../../../lib/products-auth";
import {readReviewSignRequest} from "../../../../lib/orders-review-sign-policy.mjs";
import {parseStageApprovalRead,parseStageApprovalWrite,stageApprovalError} from "../../../../lib/preparing-stage-approval-policy.mjs";
import {getStageApproval,changeStageApproval,stageApprovalDownload} from "../../../../lib/preparing-stage-approval-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
export const maxDuration=60;
const headers={"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff"};
const respond=(data,status=200)=>NextResponse.json(data,{status,headers});
async function auth(){
 const gate=await getDirectAccountGate(["Projects Preparing"]);
 if(!gate.ok||!gate.account)throw stageApprovalError("Access denied.",gate.status||403);
 return gate.account;
}
function failed(error){const known=error?.stageApprovalPublic||error?.reviewSignPublic;return respond({ok:false,error:known?error.message:"Project Stage Approval unavailable. Refresh and try again."},known?error.status:503);}
export async function GET(request){
 try{
  const account=await auth(),query=parseStageApprovalRead(new URL(request.url).searchParams);
  if(!query.download)return respond(await getStageApproval(account,query.projectId,query.stage));
  const {bytes,mime,filename}=await stageApprovalDownload(account,query);
  return new Response(bytes,{headers:{...headers,"Content-Type":mime,"Content-Disposition":'attachment; filename="'+filename+'"'}});
 }catch(error){return failed(error);}
}
export async function POST(request){
 try{
  const account=await auth(),input=parseStageApprovalWrite(await readReviewSignRequest(request));
  return respond(await changeStageApproval(account,input));
 }catch(error){return failed(error);}
}
