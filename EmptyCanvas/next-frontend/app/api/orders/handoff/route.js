import { after, NextResponse } from "next/server";
import { dispatchQueuedNotifications } from "../../../../lib/notification-event-worker";
import { handoffGate, loadHandoffWorkspace, decideHandoffOrder } from "../../../../lib/order-handoff-server";
import { readReviewSignRequest } from "../../../../lib/orders-review-sign-policy.mjs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
function respond(payload, status = 200) {
  return NextResponse.json(payload, { status, headers: { "Cache-Control": "private, no-store" } });
}
function failure(error) {
  const status = error?.details?.code === "42501" ? 403 : Number(error?.status);
  return respond({ error: status === 401 ? "Sign in required." : status === 403 ? "Page access or edit permission required." :
    [400,409,413,415].includes(status) ? error.message : "Unable to access the order workflow. Verify the handoff SQL is installed." },
    [400,401,403,409,413,415].includes(status) ? status : 503);
}
export async function GET(request) {
  try {
    const p = new URL(request.url).searchParams;
    const mode = p.get("mode");
    const { account, actor } = await handoffGate(mode);
    const payload = await loadHandoffWorkspace(account, actor, mode, { tab: p.get("tab") || "all", query: p.get("q") || "", cursor: p.get("cursor") || null });
    return respond(payload);
  } catch (error) { return failure(error); }
}
export async function POST(request) {
  try {
    const body = await readReviewSignRequest(request);
    const mode = body.mode;
    const { actor } = await handoffGate(mode, mode === "warehouse" ? "mark_ready" : "approve");
    await handoffGate(mode, "view_details");
    const result = await decideHandoffOrder(actor, mode, body.orderNumber, body.revision, body.quantities, body.signature, body.confirmed, body.availabilityReview === true);
    if (mode === "accounts" && result.warehouseFirst === true && result.referralId) after(async () => {
      try { await dispatchQueuedNotifications({limit:20,procurementReferral:result.referralId}); }
      catch { /* Existing durable queue can retry. */ }
    });
    return respond(result);
  } catch (error) { return failure(error); }
}
