import "server-only";
import { rpc } from "./supabase-rest";
import { resolveOrderScope, visibleOrderRow } from "./order-data-scope";
import { validateOrderApprovalPdfCertificate } from "./order-approval-pdf-policy.mjs";

const scopes = {
  current: "orders.my.export", operations: "orders.operations.export", maintenance: "orders.maintenance.export",
};

export async function loadOrderApprovalPdfCertificate({ input, account, scope }) {
  if (!input) return null;
  // The route already verifies access. Recheck the owner of the precise
  // source rows, not just previously authorized IDs, before reading ink.
  const actor = String(account?.teamMemberId || account?.userSupabaseId || "").trim();
  if (scope === "review") {
    // The certificate RPC itself verifies the exact supervisor relationship.
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(actor)) return null;
  } else if (Object.hasOwn(scopes, scope)) {
    const resolved = await resolveOrderScope(account, scopes[scope]);
    if (!visibleOrderRow({ team_member_id: input.p_owner }, resolved)) return null;
    if (scope === "current" && resolved.scope === null &&
        actor !== input.p_owner) return null;
  } else return null;
  try {
    const data = await rpc("erp_order_review_pdf_certificate_v1", { ...input, p_scope: scope, p_actor: actor || null });
    return validateOrderApprovalPdfCertificate(data, input);
  } catch {
    // Do not return raw SQL errors or signature image data to callers.
    const error = new Error("Order approval could not be verified. Please retry the PDF export.");
    error.status = 503;
    throw error;
  }
}
