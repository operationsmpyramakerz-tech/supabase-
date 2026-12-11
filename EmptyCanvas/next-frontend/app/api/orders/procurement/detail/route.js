import { NextResponse } from "next/server";
import { procurementDetail, procurementGate } from "../../../../../lib/procurement-orders-server";

export const dynamic = "force-dynamic";
const reply = (data, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const view = params.get("view");
    if (!["pricing", "history"].includes(view)) return reply({ error: "Invalid referral view." }, 400);
    const { actor } = await procurementGate(view === "history" ? "history" : "view_details");
    return reply(await procurementDetail(actor, {
      referralId: params.get("referralId"), view, tab: params.get("tab"), revision: params.get("revision"),
    }));
  } catch (error) {
    const status = error?.details?.code === "42501" ? 403 : Number(error?.status);
    if (status === 403) return reply({ error: "Procurement Orders access required." }, 403);
    if ([400, 401, 404, 409].includes(status)) return reply({ error: error.message }, status);
    return reply({ error: "Procurement details are unavailable. Please try again." }, 503);
  }
}
