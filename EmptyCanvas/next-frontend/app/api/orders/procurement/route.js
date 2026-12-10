import { NextResponse } from "next/server";
import { procurementGate, procurementOrders } from "../../../../lib/procurement-orders-server";

export const dynamic = "force-dynamic";
const reply = (data, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
export async function GET(request) {
  try {
    const { actor } = await procurementGate();
    const params = new URL(request.url).searchParams;
    return reply(await procurementOrders(actor, { number: params.get("number"), cursor: params.get("cursor") }));
  } catch (error) {
    const status = error?.details?.code === "42501" ? 403 : Number(error?.status);
    if ([400,401,403].includes(status)) return reply({ error: status === 403 ? "Procurement Orders access required." : error.message }, status);
    return reply({ error: "Procurement Orders is unavailable. Please try again." }, 503);
  }
}
