import { NextResponse } from "next/server";
import { getLegacyAccountGate } from "../../../../lib/products-auth";
import { featureGate } from "../../../../lib/feature-permissions-server";
import { resolveOrderScope, visibleOrderRow } from "../../../../lib/order-data-scope";
import { canViewMyOrderRow } from "../../../../lib/my-orders-owner-visibility.mjs";
import { loadRawOrderRowsByIds } from "../../../../lib/order-details-data";
import { orderApprovalPdfInput } from "../../../../lib/order-approval-pdf-policy.mjs";
import { loadOrderApprovalPdfCertificate } from "../../../../lib/order-approval-pdf-service";
import { loadHandoffOrderApprovalCertificate } from "../../../../lib/handoff-approval-signatures-server";
import { readReviewSignRequest, reviewSignTarget } from "../../../../lib/orders-review-sign-policy.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const revalidate = 0;

const scopes = {
  operations: [["Requested Orders", "Operations Orders"], ["orders.operations.view", "orders.operations.details", "orders.operations.export"], "orders.operations.details"],
  current: [["Current Orders"], ["orders.my.view", "orders.my.view_details", "orders.my.export"], "orders.my.view_details"],
  review: [["Orders Review"], ["orders.review.view", "orders.review.view_details"], null],
  maintenance: [["Maintenance Orders"], ["orders.maintenance.view", "orders.maintenance.details", "orders.maintenance.export"], "orders.maintenance.details"],
};
const respond = (payload = { signatures: [] }, status = 200) => NextResponse.json(payload, {
  status, headers: { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" },
});

export async function POST(request) {
  try {
    const body = await readReviewSignRequest(request);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["scope", "orderNumber", "orderIds"].includes(key))) return respond(undefined, 400);
    const { scope, orderNumber, orderIds } = body;
    if (typeof scope !== "string") return respond(undefined, 400);
    if (typeof orderNumber !== "string" || !/^[1-9]\d{0,9}$/.test(orderNumber)) return respond(undefined, 400);
    let certificate;
    if (scope === "accounts" || scope === "warehouse") {
      // Queue authorization and exact row identity come from the server, not
      // from IDs that may represent only the currently displayed handoff tab.
      if (orderIds !== undefined) return respond(undefined, 400);
      certificate = await loadHandoffOrderApprovalCertificate({ scope, orderNumber });
    } else {
      if (!Object.hasOwn(scopes, scope) || !Array.isArray(orderIds) || orderIds.length < 1 ||
          orderIds.length > 500 || new Set(orderIds).size !== orderIds.length ||
          orderIds.some(id => typeof id !== "string" || !/^[1-9]\d{0,18}$/.test(id))) return respond(undefined, 400);
      const [pages, features, detailsKey] = scopes[scope];
      let gate = await getLegacyAccountGate(pages);
      for (const feature of features) gate = featureGate(gate, feature);
      if (!gate.ok || !gate.account) return respond(undefined, gate.status || 403);
      const rows = await loadRawOrderRowsByIds(orderIds);
      if (!Array.isArray(rows) || rows.length !== orderIds.length) return respond(undefined, 404);
      if (detailsKey) {
        const detailsScope = await resolveOrderScope(gate.account, detailsKey);
        if (!rows.every(row => visibleOrderRow(row, detailsScope))) return respond(undefined, 403);
      }
      if (scope === "current") {
        // Match My Orders visibility independently of an optional details
        // scope; helper also enforces the export owner/scope.
        const view = await resolveOrderScope(gate.account, "orders.my.view");
        if (!rows.every(row => canViewMyOrderRow(row, gate.account, view))) return respond(undefined, 403);
      }
      if (rows.some(row => String(row.source_proposal_id || "").trim())) return respond();
      const source = reviewSignTarget(rows[0]?.order_type, `ORD-${orderNumber}`);
      const maintenance = source?.action === "orders.review.request_maintenance";
      const input = orderApprovalPdfInput(rows, orderIds, maintenance || scope === "maintenance" ? "maintenance-pdf" : "pdf");
      if (!input || input.p_number !== orderNumber) return respond();
      // Review must also pass the immutable certificate RPC's exact school
      // supervisor check. Other scopes are rechecked against export grants.
      certificate = await loadOrderApprovalPdfCertificate({ input, account: gate.account, scope });
    }
    if (!certificate) return respond();
    return respond({ orderNumber, signatures: certificate.signatures
      .map(({ name, decidedAt, png, ordinal, role }) => ({ name, decidedAt, png, ordinal, ...(role === "accounts" ? { role } : {}) }))
      .sort((a, b) => a.ordinal - b.ordinal) });
  } catch (error) {
    const status = Number(error?.status);
    return respond(undefined, [400, 401, 403, 404, 409, 413, 415].includes(status) ? status : 503);
  }
}
