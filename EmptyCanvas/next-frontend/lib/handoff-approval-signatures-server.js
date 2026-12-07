import "server-only";
import { rpc } from "./supabase-rest";
import { orderApprovalPdfInput, validateOrderApprovalPdfCertificate } from "./order-approval-pdf-policy.mjs";
import { handoffGate } from "./order-handoff-server";
import { featureAllowed } from "./feature-permissions-registry";

// Accounts/Warehouse have separate queue grants. The SQL certificate's
// "operations" branch validates immutable document material, and relies on
// the calling server for its scope check. Here that check is the exact
// service-only handoff lookup, with BOTH detail and export privileges.
export async function loadHandoffOrderApprovalCertificate({ scope, orderNumber }) {
  if (scope !== "accounts" && scope !== "warehouse") return null;
  const { actor, account } = await handoffGate(scope, "view_details");
  if (!featureAllowed(account, `orders.${scope}.export`)) {
    throw Object.assign(new Error("Order export permission required."), { status: 403 });
  }
  const details = scope === "accounts" ? await import("./accounts-order-details-server") : await import("./warehouse-order-details-server");
  const load = scope === "accounts" ? details.loadAccountsOrderSnapshot : details.loadWarehouseOrderSnapshot;
  const assertFresh = scope === "accounts" ? details.assertAccountsOrderFresh : details.assertWarehouseOrderFresh;
  const snapshot = await load(actor, orderNumber, { includeCatalogDetails: false });
  const ids = snapshot.order.items.map(item => String(item.id));
  const input = orderApprovalPdfInput(snapshot.rows, ids, "pdf");
  if (!input || input.p_number !== orderNumber || snapshot.rows.some(row => String(row.source_proposal_id || "").trim())) return null;
  const data = await rpc("erp_order_review_pdf_certificate_v1", { ...input, p_scope: "operations", p_actor: actor });
  const certificate = validateOrderApprovalPdfCertificate(data, input);
  if (certificate) await assertFresh(actor, snapshot);
  return certificate;
}
