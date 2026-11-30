import {NextResponse} from "next/server";
import {getDirectAccountGate} from "../../../../lib/products-auth";
import {readReviewSignRequest} from "../../../../lib/orders-review-sign-policy.mjs";
import {parseSettlementApprovalRead,parseSettlementApprovalWrite,settlementApprovalError} from "../../../../lib/expense-settlement-approval-policy.mjs";
import {getSettlementApproval,changeSettlementApproval,settlementApprovalDownload} from "../../../../lib/expense-settlement-approval-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
export const maxDuration=60;
const headers={"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const respond=(data,status=200)=>NextResponse.json(data,{status,headers});
async function auth(){
 const gate=await getDirectAccountGate(["Expenses","Expenses Users"]);
 if(!gate.ok||!gate.account)throw settlementApprovalError("Access denied.",gate.status||403);
 return gate.account;
}
function failed(error){const known=error?.settlementApprovalPublic||error?.reviewSignPublic;return respond({ok:false,error:known?error.message:"Settlement approval unavailable. Refresh and try again."},known?error.status:503);}
export async function GET(request){
 try{
  const account=await auth(),query=parseSettlementApprovalRead(new URL(request.url).searchParams);
  if(!query.download)return respond(await getSettlementApproval(account,query.expenseId));
  const result=await settlementApprovalDownload(account,query);
  if(result.evidenceUrl)return new Response(null,{status:307,headers:{...headers,Location:result.evidenceUrl}});
  return new Response(result.bytes,{headers:{...headers,"Content-Type":"application/pdf","Content-Disposition":'attachment; filename="'+result.filename+'"'}});
 }catch(error){return failed(error);}
}
export async function POST(request){
 try{
  const account=await auth(),input=parseSettlementApprovalWrite(await readReviewSignRequest(request));
  return respond(await changeSettlementApproval(account,input));
 }catch(error){return failed(error);}
}
