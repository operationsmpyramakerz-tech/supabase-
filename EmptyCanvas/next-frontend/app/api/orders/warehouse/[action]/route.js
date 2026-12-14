import { assertOrderRecordVisible } from "../../../../../lib/order-page-member-server";
import { rpc } from "../../../../../lib/supabase-rest";
import { after, NextResponse } from "next/server";
import { handoffGate, warehouseOrderPermissions } from "../../../../../lib/order-handoff-server";
import { loadWarehouseOrderSnapshot, loadWarehouseOrderHistory, assertWarehouseOrderFresh } from "../../../../../lib/warehouse-order-details-server";
import { loadHandoffOrderApprovalCertificate } from "../../../../../lib/handoff-approval-signatures-server";
import { featureAllowed } from "../../../../../lib/feature-permissions-registry";
import { renderAccountsOrderExport } from "../../../../../lib/order-export-service";
import { warehouseExportColumns } from "../../../../../lib/warehouse-order-export-policy.mjs";
import { exportDocumentOrigin } from "../../../../../lib/export-product-resource.mjs";
import { canDownloadSharedOrderInstructions } from "../../../../../lib/order-instructions-access";
import { dispatchQueuedNotifications } from "../../../../../lib/notification-event-worker";
import { procurementReferralStatus, sendProcurementShortages } from "../../../../../lib/procurement-orders-server";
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
    : respond({ error: "Warehouse order data is unavailable. Please try again." }, 503);
}
export async function GET(request, context) {
  try {
    const { action } = await context.params;
    const permission = { details: "view_details", history: "history" }[action];
    if (!["details","history"].includes(action)) return respond({ error: "Unsupported action." }, 404);
    const params = new URL(request.url).searchParams;
    if (params.getAll("number").length !== 1) return respond({ error: "Order number required." }, 400);
    const { actor, account } = await handoffGate("warehouse", permission);
    const number = params.get("number");
    if (action === "history") return respond(await loadWarehouseOrderHistory(actor, number));
    const snapshot = await loadWarehouseOrderSnapshot(actor, number, { includeFinancialDetails: true });
    const permissions = warehouseOrderPermissions(account);
    const order = snapshot.order;
    if (permissions.mark_ready && order.canAct && order.managedPreparation && !order.withdrawalReturn &&
        order.items.some(item => Number(item.toPrepareQty) > 0)) {
      order.procurement = await procurementReferralStatus(actor, number);
    }
    return respond({ order, permissions, canAct: order.canAct === true });
  } catch (error) { return failure(error); }
}
export async function POST(request, context) {
  try {
    const { action } = await context.params;
    if (action === "send-to-procurement") {
      const { actor } = await handoffGate("warehouse", "mark_ready");
      const result = await sendProcurementShortages(actor, await readReviewSignRequest(request));
      if (!result.alreadySent && result.referralId) after(async () => {
        try { await dispatchQueuedNotifications({ limit: 20, procurementReferral: result.referralId }); }
        catch { /* The durable queue is retried by the existing worker. */ }
      });
      return respond({ sentAt: result.sentAt, alreadySent: result.alreadySent });
    }
    if (action === "withdrawal-receive") {
      const { actor } = await handoffGate("warehouse", "mark_ready");
      await handoffGate("warehouse", "view_details");
      const body = await readReviewSignRequest(request);
      if (!/^[1-9]\d{0,9}$/.test(String(body.orderNumber)) || !/^[a-f0-9]{32}$/.test(String(body.revision)) ||
          !body.quantities || Array.isArray(body.quantities) || typeof body.quantities !== "object" ||
          !Object.keys(body.quantities).length || Object.keys(body.quantities).length > 500 ||
          Object.entries(body.quantities).some(([id, qty]) => !/^[1-9]\d{0,19}$/.test(id) ||
            typeof qty !== "number" || !Number.isFinite(qty) || qty <= 0 || qty > 1e9)) {
        return respond({ error: "Enter valid Warehouse receipt quantities." }, 400);
      }
      await assertOrderRecordVisible(actor,"orders.warehouse",{number:body.orderNumber});
      try {
        return respond(await rpc("erp_withdrawal_return_v1", {
          p_actor: actor, p_number: String(body.orderNumber), p_action: "check-in", p_revision: body.revision,
          p_ids: [], p_quantities: body.quantities, p_photos: [],
        }, { profileName: "orders.withdrawal.check-in" }));
      } catch (error) {
        if (["22023","23514","42501"].includes(error?.details?.code)) {
          return respond({ error: error.message }, error.details.code === "42501" ? 403 : 409);
        }
        throw error;
      }
    }
    if (action !== "export") return respond({ error: "Unsupported action." }, 404);
    const { actor, account } = await handoffGate("warehouse", "export");
    const body = await readReviewSignRequest(request);
    if (!["pdf", "excel"].includes(body.kind)) return respond({ error: "Invalid export format." }, 400);
    if (body.instruction && !canDownloadSharedOrderInstructions(account)) return respond({ error: "Downloading order instructions is not permitted." }, 403);
    const snapshot = await loadWarehouseOrderSnapshot(actor, body.orderNumber);
    // Preserve the existing export-only path. Saved ink requires details access too.
    const includeApprovalSignatures = typeof body.includeApprovalSignatures === "boolean" ? body.includeApprovalSignatures : body.includeSignatures === true;
    const approvalCertificate = body.kind === "pdf" && includeApprovalSignatures &&
      featureAllowed(account, "orders.warehouse.view_details")
      ? await loadHandoffOrderApprovalCertificate({ scope: "warehouse", orderNumber: String(snapshot.order.orderNumber) })
      : null;
    const result = await renderAccountsOrderExport({
      includeSignatures: body.includeSignatures !== false, includeApprovalSignatures,
      includeFooterSignatures: body.includeFooterSignatures, approvalCertificate,
      account, order: snapshot.order, kind: body.kind,
      columns: warehouseExportColumns(body.columns), sortMode: body.sortMode, signatureLabels: body.signatureLabels,
      instruction: body.instruction, showGrandTotal: false, hideFinancialSummary: true,
      publicOrigin: exportDocumentOrigin(request, process.env.ERP_PUBLIC_APP_ORIGIN),
    });
    await assertWarehouseOrderFresh(actor, snapshot);
    const fileName = `ORD-${snapshot.order.orderNumber}.${body.kind === "excel" ? "xlsx" : "pdf"}`;
    const buffer = Buffer.isBuffer(result.buffer) ? result.buffer : Buffer.from(result.buffer);
    return new Response(buffer, { status: 200, headers: { ...headers,
      "Content-Type": result.contentType, "Content-Disposition": `attachment; filename="${fileName}"`,
      "Content-Length": String(buffer.length),
    } });
  } catch (error) { return failure(error); }
}
