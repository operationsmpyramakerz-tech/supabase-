import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../lib/products-auth";
import { directPageMutationAccess } from "../../../../lib/order-action-auth";
import { featureAllowed } from "../../../../lib/feature-permissions-registry";
import { recordOperationsHistory } from "../../../../lib/order-history-server";
import { invalidateLegacyOperationsCaches } from "../../../../lib/operations-orders-data";
import { rpc } from "../../../../lib/supabase-rest";

export const dynamic = "force-dynamic";
const pages = { review: "Orders Review", accounts: "Accounts Orders" };
const grants = {
  review: ["orders.review.view","orders.review.view_details"],
  accounts: ["orders.accounts.view","orders.accounts.view_details"],
};
const approval = {
  review: ["orders.review.approve","orders.review.bulk_approve"],
  accounts: ["orders.accounts.approve"],
};

const send = (body,status=200) => NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
async function gate(mode, write=false) {
  if (!Object.hasOwn(pages,mode)) throw Object.assign(new Error("Invalid amendment workspace."),{status:400});
  const auth=await getDirectAccountGate([pages[mode]]);
  if (!auth.ok || !auth.account) throw Object.assign(new Error("Workspace access is required."),{status:auth.status || 403});
  const keys=[...grants[mode],...(write ? approval[mode] : [])];
  if (!keys.every(key=>featureAllowed(auth.account,key))
    || (write && directPageMutationAccess(auth.account,[pages[mode]])!==true)) {
    throw Object.assign(new Error("Amendment permission is required."),{status:403});
  }
  const actor=String(auth.memberId || auth.account.teamMemberId || auth.account.userSupabaseId || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(actor)) throw Object.assign(new Error("Unable to verify account."),{status:403});
  return {actor, account:auth.account};
}
function failure(error) {
  const code=error?.details?.code;
  if (code==="PGRST202") return send({ok:false,error:"Install the Operations Order Amendments SQL first."},503);
  const status=code==="42501" ? 403 : code==="23514" ? 409 : code==="22023" ? 400 : error?.status || 503;
  return send({ok:false,error:status===503?"Order amendments are unavailable. Refresh and try again.":error.message},status);
}

export async function GET(request) {
  try {
    const mode=new URL(request.url).searchParams.get("mode");
    const {actor,account}=await gate(mode);
    const list=await rpc("erp_list_order_amendments_v1",{p_actor:actor,p_mode:mode});
    const canWrite=approval[mode].every(key=>featureAllowed(account,key))
      && directPageMutationAccess(account,[pages[mode]])===true;
    return send({items:(Array.isArray(list)?list:[]).map(item=>({...item,canSign:canWrite && item.canSign===true}))});
  } catch(error) { return failure(error); }
}

export async function POST(request) {
  try {
    const body=await request.json().catch(()=>null);
    const {mode,id,revision,signature,decision,confirmed}=body || {};
    if (confirmed!==true || !/^[1-9]\d{0,17}$/.test(String(id)) || !/^[a-f0-9]{32}$/.test(String(revision))
      || !["approve","reject"].includes(decision)
      || (decision==="approve" && !/^[1-9]\d{0,17}$/.test(String(signature)))) return send({error:"Confirm the current amendment first."},400);
    const {actor,account}=await gate(mode,true);
    const result=await rpc("erp_decide_order_amendment_v1",{
      p_actor:actor,p_mode:mode,p_id:String(id),p_baseline:String(revision),
      p_signature:decision==="approve"?String(signature):null,p_decision:decision,p_confirmed:true,
    });
    if(result?.ok!==true) return send({error:"Amendment decision could not be verified."},409);
    if (result.status==="applied") {
      await Promise.all([
        recordOperationsHistory(account,[{number:result.orderNumber,maintenance:false}],"edit-save",{success:true}),
        invalidateLegacyOperationsCaches(account).catch(()=>{}),
      ]);
    }
    return send(result);
  } catch(error) { return failure(error); }
}
