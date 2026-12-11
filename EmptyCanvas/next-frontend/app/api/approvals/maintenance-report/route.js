import { assertOrderRecordVisible, orderScopeMemberId } from "../../../../lib/order-page-member-server";
import {NextResponse} from "next/server";
import {getDirectAccountGate} from "../../../../lib/products-auth";
import {readReviewSignRequest} from "../../../../lib/orders-review-sign-policy.mjs";
import {parseMaintenanceReportApprovalRead,parseMaintenanceReportApprovalWrite,maintenanceReportApprovalError,maintenanceReportApprovalAccess} from "../../../../lib/maintenance-report-approval-policy.mjs";
import {getMaintenanceReportApproval,changeMaintenanceReportApproval,maintenanceReportApprovalDocument,renderMaintenanceReportApprovalPdf} from "../../../../lib/maintenance-report-approval-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
export const maxDuration=60;
const headers={"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff"};
const respond=(data,status=200)=>NextResponse.json(data,{status,headers});
async function auth(){
 const gate=await getDirectAccountGate(["Maintenance Orders"]);
 if(!gate.ok||!gate.account)throw maintenanceReportApprovalError("Access denied.",gate.status||403);
 if(!maintenanceReportApprovalAccess(gate.account))throw maintenanceReportApprovalError("Maintenance Report Approvals access denied.",403);
 return gate.account;
}
async function verifyOrderVisibility(account,number){
 try { await assertOrderRecordVisible(orderScopeMemberId(account),"orders.maintenance",{number}); }
 catch(error) {
  if(error?.status===403) throw maintenanceReportApprovalError("This order is outside your permitted users.",403);
  throw error;
 }
}
function failed(error){return respond({ok:false,error:error?.maintenanceReportApprovalPublic||error?.reviewSignPublic?error.message:"Maintenance Report Approval unavailable. Refresh and try again."},
 error?.maintenanceReportApprovalPublic||error?.reviewSignPublic?error.status:503);}
export async function GET(request){
 try{
  const account=await auth(),query=parseMaintenanceReportApprovalRead(new URL(request.url).searchParams);
  await verifyOrderVisibility(account,query.number);
  if(!query.download)return respond(await getMaintenanceReportApproval(account,query.number));
  const {payload,certificate}=await maintenanceReportApprovalDocument(account,query);
  const bytes=await renderMaintenanceReportApprovalPdf(payload,certificate);
  return new Response(bytes,{headers:{...headers,"Content-Type":"application/pdf","Content-Disposition":'attachment; filename="Maintenance-Report-ORD-'+query.number+(certificate?'-approved':'-review')+'.pdf"'}});
 }catch(error){return failed(error);}
}
export async function POST(request){
 try{
  const account=await auth(),input=parseMaintenanceReportApprovalWrite(await readReviewSignRequest(request));
  await verifyOrderVisibility(account,input.number);
  return respond(await changeMaintenanceReportApproval(account,input));
 }catch(error){return failed(error);}
}
