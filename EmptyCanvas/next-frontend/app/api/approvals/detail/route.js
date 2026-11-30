import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../lib/products-auth";
import { featureAllowed } from "../../../../lib/feature-permissions-registry";
import { getCenterDetail } from "../../../../lib/approval-center";
import { centerError, parseCenterDetail } from "../../../../lib/approval-center-policy.mjs";
export const dynamic="force-dynamic";
export const revalidate=0;
export const runtime="nodejs";
const respond=(data,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff"}});
export async function GET(request) {
  try {
    const gate=await getDirectAccountGate([]);
    if(!gate.ok||!gate.account)throw centerError("Authentication required.",gate.status||503);
    if(!featureAllowed(gate.account,"account.view"))throw centerError("Approvals Center access denied.",403);
    return respond({ok:true,detail:await getCenterDetail(gate.account,parseCenterDetail(new URL(request.url).searchParams))});
  } catch(error) {
    const status=error?.centerPublicError?error.status:503;
    return respond({ok:false,error:error?.centerPublicError?error.message:"Approval queue is unavailable. Please try again."},status);
  }
}
