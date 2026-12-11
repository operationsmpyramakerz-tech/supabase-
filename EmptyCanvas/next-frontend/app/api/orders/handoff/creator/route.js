import { NextResponse } from "next/server";
import { handoffGate } from "../../../../../lib/order-handoff-server";
import { procurementGate } from "../../../../../lib/procurement-orders-server";
import { getOrderCreatorPublicContact } from "../../../../../lib/team-members-service";
import { assertOrderRecordVisible } from "../../../../../lib/order-page-member-server";
import { rpc } from "../../../../../lib/supabase-rest";

export const dynamic = "force-dynamic";
const respond = (payload,status=200) => NextResponse.json(payload,{status,headers:{"Cache-Control":"private, no-store"}});

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const mode = params.get("mode");
  const number = params.get("number");
  const referral = params.get("referralId");
  const tab = params.get("tab");
  const handoff = mode === "accounts" || mode === "warehouse";
  if (handoff ? (!/^[1-9]\d{0,9}$/.test(number || "") || referral !== null || tab !== null) :
      (!["procurement","receiving"].includes(mode) || number !== null || !/^[1-9]\d{0,17}$/.test(referral || "") ||
       !(mode === "receiving" ? tab === "purchased" : ["not_started","purchased","delivered"].includes(tab)))) {
    return respond({error:"Invalid order reference."},400);
  }
  try {
    const {actor} = handoff ? await handoffGate(mode,"view_details") : mode === "receiving"
      ? await handoffGate("warehouse","mark_ready") : await procurementGate("view_creator");
    if (mode === "receiving") await handoffGate("warehouse","view_details");
    await assertOrderRecordVisible(actor,"orders."+(mode==="receiving"?"warehouse":mode),handoff?{number}:{referral});
    const creator = await rpc("erp_order_handoff_creator_v1",{
      p_member:actor,p_mode:mode,p_number:number,p_referral:referral,p_tab:tab,
    },{profileName:"orders.handoff.creator"});
    const profile = creator ? await getOrderCreatorPublicContact(creator) : null;
    return profile ? respond({profile}) : respond({error:"Creator details are not available."},404);
  } catch (error) {
    const status = error?.details?.code === "42501" ? 403 : Number(error?.status);
    if (status === 401 || status === 403) return respond({error:"Creator details are not available."},status);
    return respond({error:"Could not load creator details."},503);
  }
}
