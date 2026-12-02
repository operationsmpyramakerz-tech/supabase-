import { NextResponse } from "next/server";
import { getLegacyAccountGate } from "../../../../../lib/products-auth";
import { featureGate } from "../../../../../lib/feature-permissions-server";
import { loadOrderHistory } from "../../../../../lib/order-history-server";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";
const respond = (data, status = 200) => NextResponse.json(data, {
  status, headers: { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" },
});

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.getAll("number").length !== 1) return respond({ error: "Order number required." }, 400);
    const gate = featureGate(featureGate(featureGate(await getLegacyAccountGate(["Requested Orders", "Operations Orders"]), "orders.operations.view"), "orders.operations.details"), "orders.operations.history");
    if (!gate.ok) return respond({ error: gate.error || "Order details access denied." }, gate.status || 403);
    return respond(await loadOrderHistory(gate.account, params.get("number")));
  } catch (error) {
    const status = Number(error?.status);
    return [400,401,403,404,409].includes(status) ? respond({error: error.message}, status)
      : respond({error: "Order history is unavailable. Please try again or check the history SQL installation."},503);
  }
}
