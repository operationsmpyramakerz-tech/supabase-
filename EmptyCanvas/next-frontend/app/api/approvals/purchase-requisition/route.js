import {NextResponse} from "next/server";
import {getDirectAccountGate} from "../../../../lib/products-auth";
import {readReviewSignRequest} from "../../../../lib/orders-review-sign-policy.mjs";
import {parsePrApprovalRead,parsePrApprovalWrite,prApprovalError,prApprovalAccess} from "../../../../lib/pr-approval-policy.mjs";
import {getPrApproval,changePrApproval,prApprovalDocument} from "../../../../lib/pr-approval-service";
import {renderPrPdf} from "../../../../lib/purchase-requisition-render";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
export const maxDuration=60;
const headers={"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff"};
const respond=(data,status=200)=>NextResponse.json(data,{status,headers});
async function auth(){
 const gate=await getDirectAccountGate(["Requested Orders","Operations Orders"]);
 if(!gate.ok||!gate.account)throw prApprovalError("Access denied.",gate.status||403);
 if(!prApprovalAccess(gate.account))throw prApprovalError("Purchase Requisition Approvals access denied.",403);
 return gate.account;
}
function failed(error){return respond({ok:false,error:error?.prApprovalPublic||error?.reviewSignPublic?error.message:"Purchase Requisition Approval unavailable. Refresh and try again."},
 error?.prApprovalPublic||error?.reviewSignPublic?error.status:503);}
export async function GET(request){
 try{
  const account=await auth(),query=parsePrApprovalRead(new URL(request.url).searchParams);
  if(!query.download)return respond(await getPrApproval(account,query.number));
  const {form,certificate}=await prApprovalDocument(account,query);
  const bytes=await renderPrPdf(form,{approvalPreview:!certificate,approvalCertificate:certificate});
  return new Response(bytes,{headers:{...headers,"Content-Type":"application/pdf","Content-Disposition":'attachment; filename="PR-ORD-'+query.number+(certificate?'-approved':'-review')+'.pdf"'}});
 }catch(error){return failed(error);}
}
export async function POST(request){
 try{
  const account=await auth(),input=parsePrApprovalWrite(await readReviewSignRequest(request));
  return respond(await changePrApproval(account,input));
 }catch(error){return failed(error);}
}
