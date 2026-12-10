import { NextResponse } from "next/server";
import { procurementWorkspaceGate, procurementOrders, transitionProcurementOrder } from "../../../../lib/procurement-orders-server";
import { readReviewSignRequest } from "../../../../lib/orders-review-sign-policy.mjs";

export const dynamic = "force-dynamic";
const reply = (data, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
function unavailable(error) {
  const status = error?.details?.code === "42501" ? 403 : Number(error?.status);
  if ([400,401,403,409,413,415].includes(status)) return reply({ error: status === 403 ? "You do not have access to this action." : error.message }, status);
  return reply({ error: "Procurement Orders is unavailable. Please try again." }, 503);
}
export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const warehouse = params.get("warehouse") === "1";
    const { actor } = await procurementWorkspaceGate(warehouse);
    return reply(await procurementOrders(actor, {
      number: params.get("number"), cursor: params.get("cursor"), tab: params.get("tab"), warehouse,
    }));
  } catch (error) { return unavailable(error); }
}
export async function POST(request) {
  try {
    const body = await readReviewSignRequest(request,{maxBytes:60000});
    if (!["purchase","receive"].includes(body?.action)) return reply({error:"Invalid status action."},400);
    const { actor } = await procurementWorkspaceGate(body.action === "receive");
    return reply(await transitionProcurementOrder(actor, body));
  } catch (error) { return unavailable(error); }
}
