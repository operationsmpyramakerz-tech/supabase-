import {NextResponse} from "next/server";
import {getDirectAccountGate} from "../../../../lib/products-auth";
import {reviewSignAction} from "../../../../lib/orders-review-sign";
import {reviewSignError,readReviewSignRequest} from "../../../../lib/orders-review-sign-policy.mjs";
export const dynamic="force-dynamic";
export const revalidate=0;
export const runtime="nodejs";
const respond=(data,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff"}});
async function session(){
 const gate=await getDirectAccountGate([]);
 if(!gate.ok||!gate.account)throw reviewSignError("Authentication required.",gate.status||503);
 return gate.account;
}
const failed=error=>respond({ok:false,error:error?.reviewSignPublic?error.message:"Order approval is unavailable. Refresh and check that Phase 5 SQL is installed."},error?.reviewSignPublic?error.status:503);
export async function GET(request){
 try{
  const account=await session(),params=new URL(request.url).searchParams;
  if([...params.keys()].some(k=>params.getAll(k).length!==1))throw reviewSignError("Invalid order approval request.");
  return respond(await reviewSignAction(account,Object.fromEntries(params),"read"));
 }catch(error){return failed(error);}
}
export async function POST(request){
 try{
  const account=await session();
  const body=await readReviewSignRequest(request);
  return respond(await reviewSignAction(account,body,body?.operation??"invalid"));
 }catch(error){return failed(error);}
}
