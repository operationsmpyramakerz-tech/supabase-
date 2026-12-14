import { NextResponse } from "next/server";
import { handoffGate, accountsOrderPermissions, loadAccountsOrderSignaturePreview } from "../../../../../lib/order-handoff-server";
import { loadAccountsOrderSnapshot, loadAccountsOrderHistory, assertAccountsOrderFresh } from "../../../../../lib/accounts-order-details-server";
import { loadHandoffOrderApprovalCertificate } from "../../../../../lib/handoff-approval-signatures-server";
import { featureAllowed } from "../../../../../lib/feature-permissions-registry";
import { renderAccountsOrderExport } from "../../../../../lib/order-export-service";
import { exportDocumentOrigin } from "../../../../../lib/export-product-resource.mjs";
import { canDownloadSharedOrderInstructions } from "../../../../../lib/order-instructions-access";
import { readReviewSignRequest } from "../../../../../lib/orders-review-sign-policy.mjs";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };
const respond = (data, status = 200) => NextResponse.json(data, { status, headers });
function failure(error) {
  const status = Number(error?.status);
  return [400,401,403,404,409,413,415].includes(status)
    ? respond({ error: error.message }, status)
    : respond({ error: "Accounts order data is unavailable. Please try again." }, 503);
}
export async function GET(request, context) {
  try {
    const { action } = await context.params;
    const permission = { details: "view_details", history: "history", "signature-preview": "approve" }[action];
    if (!["details","history","signature-preview"].includes(action)) return respond({ error: "Unsupported action." }, 404);
    const params = new URL(request.url).searchParams;
    if (params.getAll("number").length !== 1) return respond({ error: "Order number required." }, 400);
    const { actor, account } = await handoffGate("accounts", permission);
    const number = params.get("number");
    if (action === "signature-preview") {
      await handoffGate("accounts", "view_details");
      return respond(await loadAccountsOrderSignaturePreview(actor, number));
    }
    if (action === "history") return respond(await loadAccountsOrderHistory(actor, number));
    const snapshot = await loadAccountsOrderSnapshot(actor, number);
    return respond({ order: snapshot.order, permissions: accountsOrderPermissions(account), canAct: snapshot.order.canAct === true });
  } catch (error) { return failure(error); }
}
export async function POST(request, context) {
  try {
    const { action } = await context.params;
    if (action !== "export") return respond({ error: "Unsupported action." }, 404);
    const { actor, account } = await handoffGate("accounts", "export");
    const body = await readReviewSignRequest(request);
    if (!["pdf", "excel"].includes(body.kind)) return respond({ error: "Invalid export format." }, 400);
    if (body.instruction && !canDownloadSharedOrderInstructions(account)) return respond({ error: "Downloading order instructions is not permitted." }, 403);
    const snapshot = await loadAccountsOrderSnapshot(actor, body.orderNumber);
    // Preserve the existing export-only path. Saved ink requires details access too.
    const includeApprovalSignatures = typeof body.includeApprovalSignatures === "boolean" ? body.includeApprovalSignatures : body.includeSignatures === true;
    const approvalCertificate = body.kind === "pdf" && includeApprovalSignatures &&
      featureAllowed(account, "orders.accounts.view_details")
      ? await loadHandoffOrderApprovalCertificate({ scope: "accounts", orderNumber: String(snapshot.order.orderNumber) })
      : null;
    const result = await renderAccountsOrderExport({
      includeSignatures: body.includeSignatures !== false, includeApprovalSignatures,
      includeFooterSignatures: body.includeFooterSignatures, approvalCertificate,
      account, order: snapshot.order, kind: body.kind,
      columns: body.columns, sortMode: body.sortMode, signatureLabels: body.signatureLabels,
      instruction: body.instruction, showGrandTotal: body.showGrandTotal !== false,
      publicOrigin: exportDocumentOrigin(request, process.env.ERP_PUBLIC_APP_ORIGIN),
    });
    await assertAccountsOrderFresh(actor, snapshot);
    const fileName = `ORD-${snapshot.order.orderNumber}.${body.kind === "excel" ? "xlsx" : "pdf"}`;
    const buffer = Buffer.isBuffer(result.buffer) ? result.buffer : Buffer.from(result.buffer);
    return new Response(buffer, { status: 200, headers: { ...headers,
      "Content-Type": result.contentType, "Content-Disposition": `attachment; filename="${fileName}"`,
      "Content-Length": String(buffer.length),
    } });
  } catch (error) { return failure(error); }
}
