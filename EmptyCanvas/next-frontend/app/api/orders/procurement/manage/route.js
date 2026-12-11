import { NextResponse } from "next/server";
import { manageProcurementReferral } from "../../../../../lib/procurement-orders-server";
import { readReviewSignRequest } from "../../../../../lib/orders-review-sign-policy.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});
export async function POST(request) {
  try {
    const body = await readReviewSignRequest(request, { maxBytes: 60000 });
    return reply(await manageProcurementReferral(body));
  } catch (error) {
    const code = error?.details?.code;
    const status = code === "42501" ? 403 : code === "22023" ? 400 : Number(error?.status);
    if (status === 403) return reply({ error: "This Procurement action is not allowed." },403);
    if ([400,401,409,413,415].includes(status)) return reply({ error: error.message },status);
    return reply({ error: "The referral could not be updated. Try again." },503);
  }
}
