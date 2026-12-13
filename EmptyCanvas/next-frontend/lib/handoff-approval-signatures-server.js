import "server-only";
import { createHash } from "node:crypto";
import { rpc } from "./supabase-rest";
import { orderApprovalPdfInput, validateOrderApprovalPdfCertificate } from "./order-approval-pdf-policy.mjs";
import { handoffGate } from "./order-handoff-server";
import { featureAllowed } from "./feature-permissions-registry";

function accountsCard(value, orderNumber) {
  if (!value || value.orderNumber !== orderNumber || typeof value.name !== "string" ||
      !value.name.trim() || value.name.length > 160 || !Number.isFinite(Date.parse(value.decidedAt)) ||
      typeof value.png !== "string" || value.png.length < 100 || value.png.length > 300000 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value.png) || !/^[a-f0-9]{64}$/.test(value.digest)) return null;
  const bytes = Buffer.from(value.png, "base64");
  if (bytes.length < 33 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      bytes.toString("ascii", 12, 16) !== "IHDR" || bytes.readUInt32BE(16) !== 480 ||
      bytes.readUInt32BE(20) !== 180 || bytes[24] !== 8 || bytes[25] !== 4 ||
      createHash("sha256").update(bytes).digest("hex") !== value.digest) return null;
  return { name: value.name, decidedAt: value.decidedAt, png: value.png, role: "accounts", ordinal: 31 };
}

async function loadReviewCertificate(actor, snapshot, orderNumber) {
  const ids = snapshot.order.items.map(item => String(item.id));
  const input = orderApprovalPdfInput(snapshot.rows, ids, "pdf");
  if (!input || input.p_number !== orderNumber || snapshot.rows.some(row => String(row.source_proposal_id || "").trim())) return null;
  const data = await rpc("erp_order_review_pdf_certificate_v1", { ...input, p_scope: "operations", p_actor: actor });
  return validateOrderApprovalPdfCertificate(data, input);
}

// Accounts signatures are part of authorized order details, not an export.
// Orders Review signatures keep their existing separate export gate.
export async function loadHandoffOrderApprovalCertificate({ scope, orderNumber }) {
  if (scope !== "accounts" && scope !== "warehouse") return null;
  const { actor, account } = await handoffGate(scope, "view_details");
  const details = scope === "accounts" ? await import("./accounts-order-details-server") : await import("./warehouse-order-details-server");
  const load = scope === "accounts" ? details.loadAccountsOrderSnapshot : details.loadWarehouseOrderSnapshot;
  const assertFresh = scope === "accounts" ? details.assertAccountsOrderFresh : details.assertWarehouseOrderFresh;
  const snapshot = await load(actor, orderNumber, { includeCatalogDetails: false });
  const [review, signed] = await Promise.allSettled([
    featureAllowed(account, `orders.${scope}.export`) ? loadReviewCertificate(actor, snapshot, orderNumber) : null,
    snapshot.order.accountsAt ? rpc("erp_accounts_order_signature_read_v1", { p_member: actor, p_scope: scope, p_number: orderNumber }) : null,
  ]);
  // Verify the same accessible order (and approved handoff date) after these reads.
  await assertFresh(actor, snapshot);
  const signature = signed.status === "fulfilled" ? accountsCard(signed.value, orderNumber) : null;
  const reviewed = review.status === "fulfilled" ? review.value?.signatures || [] : [];
  return { signatures: [...reviewed, ...(signature ? [signature] : [])] };
}
