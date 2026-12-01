import { NextResponse } from "next/server";
import { getLegacyAccountGate } from "../../../../../lib/products-auth";
import { featureGate } from "../../../../../lib/feature-permissions-server";
import { resolveOrderScope, visibleOrderRow } from "../../../../../lib/order-data-scope";
import { loadRawOrderRowsByIds } from "../../../../../lib/order-details-data";
import { orderApprovalPdfInput } from "../../../../../lib/order-approval-pdf-policy.mjs";
import { loadOrderApprovalPdfCertificate } from "../../../../../lib/order-approval-pdf-service";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";

const respond = (payload, status = 200) => NextResponse.json(payload, {
  status,
  headers: { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" },
});

export async function POST(request) {
  // This endpoint uses the existing Operations details AND certificate-export
  // privileges. It exposes only a verified status and signer names, never ink,
  // signature versions, raw order rows, or any approval mutation.
  try {
    const gate = featureGate(featureGate(featureGate(
      await getLegacyAccountGate(["Requested Orders", "Operations Orders"]),
      "orders.operations.view"), "orders.operations.details"), "orders.operations.export");
    if (!gate.ok || !gate.account) return respond({ verified: false }, gate.status || 403);
    const body = await request.json().catch(() => null);
    const ids = body?.orderIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 500 ||
      ids.some(id => typeof id !== "string" || !/^[1-9][0-9]{0,18}$/.test(id)) ||
      new Set(ids).size !== ids.length) return respond({ verified: false }, 400);

    const detailsScope = await resolveOrderScope(gate.account, "orders.operations.details");
    const rows = await loadRawOrderRowsByIds(ids);
    if (!Array.isArray(rows) || rows.length !== ids.length ||
      !rows.every(row => visibleOrderRow(row, detailsScope))) return respond({ verified: false }, 403);
    // The existing certificate policy validates one complete approved order,
    // exact row IDs, owner, action, current revision and signed material.
    const input = orderApprovalPdfInput(rows, ids, "pdf");
    if (!input) return respond({ verified: false });
    const certificate = await loadOrderApprovalPdfCertificate({ input, account: gate.account, scope: "operations" });
    if (!certificate) return respond({ verified: false });
    return respond({
      verified: true,
      orderId: `ORD-${input.p_number}`,
      signers: [...new Set(certificate.signatures.map(signature => signature.name).filter(Boolean))],
    });
  } catch {
    // An unavailable or legacy certificate must never misrepresent a signed
    // approval or block the ordinary Operations order display.
    return respond({ verified: false }, 503);
  }
}
