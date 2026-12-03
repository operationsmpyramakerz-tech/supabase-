/**
 * The dedicated order-return email mirrors the approved Request Products
 * detail-card design. All data comes from the already validated queue event.
 * Keep this separate from other ERP email templates and delivery preferences.
 */
const ORDER_TYPES = {
  "request-products": "Request Products",
  "withdraw-products": "Withdraw Products",
  "request-maintenance": "Request Maintenance",
};
const ERP_ORIGIN = "https://operation.propyramakerz.com";
const REASON_PREFIX = "Your order was returned for revision. Reason: ";
const REASON_SUFFIX = ". Open My Orders, edit this order, and submit it again for approval.";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function configuredOrigin() {
  // Older systems have the invitation URL configured, not ERP_PUBLIC_URL.
  // Use the same canonical HTTPS fallback as the Users Center invitation.
  for (const candidate of [process.env.ERP_PUBLIC_URL, process.env.ERP_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_APP_URL, process.env.NEXT_PUBLIC_SITE_URL, ERP_ORIGIN]) {
    try {
      const parsed = new URL(String(candidate || "").trim());
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) return parsed.origin;
    } catch { /* Try the next trusted server setting. */ }
  }
  return ERP_ORIGIN;
}

function revisionDetails({ orderRevision, url, body }) {
  const number = String(orderRevision?.orderNumber ?? "").trim();
  if (!/^[1-9][0-9]{0,9}$/.test(number)) return null;
  const revisionId = String(orderRevision?.revisionRequestId ?? "").trim();
  if (!/^[1-9][0-9]{0,18}$/.test(revisionId)) return null;
  const order = `ORD-${number}`;
  // Only the exact order-specific Current Orders route stored by the SQL
  // revision trigger may become a CTA. Never trust arbitrary links in mail.
  const relative = String(url || "");
  const path = /^\/next\/orders\/(request-products|withdraw-products|request-maintenance)\?/.exec(relative);
  if (!path) return null;
  const origin = configuredOrigin();
  const supplied = new URL(relative, origin);
  if (supplied.origin !== origin || supplied.pathname !== `/next/orders/${path[1]}`
      || supplied.searchParams.get("q") !== order || supplied.searchParams.get("tab") !== "under-supervision") return null;
  // Link to the edit entry, bound to the exact returned approval cycle.
  const target = new URL("/next/orders/revise", origin);
  target.searchParams.set("order", order);
  target.searchParams.set("type", path[1]);
  target.searchParams.set("revision", revisionId);
  const message = String(body || "").trim();
  // The current revision migration stores the exact reason inside this stable
  // message envelope. Remove only that envelope; preserve user punctuation.
  const reason = message.startsWith(REASON_PREFIX) && message.endsWith(REASON_SUFFIX)
    ? message.slice(REASON_PREFIX.length, -REASON_SUFFIX.length).trim()
    : "";
  return { order, type: ORDER_TYPES[path[1]], reason: reason || "Please review your order.",
    target: target.href, imageBase: `${origin}/next/images`,
    iconBase: `${origin}/next/email-assets/order-revision/v1` };
}

export function renderOrderRevisionEmail(message = {}) {
  const details = revisionDetails(message);
  if (!details) return null; // Malformed events retain the generic safe email.
  const greeting = String(message.name || "Team Member").trim().slice(0, 100) || "Team Member";
  const { order, reason, target, imageBase, iconBase } = details;
  const safeName = escapeHtml(greeting);
  const safeReason = escapeHtml(reason).replace(/\r\n|\r|\n/g, "<br>");
  const safeTarget = escapeHtml(target);
  const image = name => escapeHtml(`${imageBase}/${name}`);
  const icon = name => escapeHtml(`${iconBase}/${name}`);
  const subject = `${order} returned for revision`;
  // Presentation tables and inline styles support Gmail and Outlook. Separate
  // halves of the cart tile recreate the overlapping detail header without
  // relying on absolute positioning, SVG, JavaScript, or negative margins.
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f1f3f8;font-family:Arial,Helvetica,sans-serif;color:#111827;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f1f3f8;border-collapse:collapse;">
<tr><td align="center" style="padding:16px 10px 24px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #dce1e8;border-radius:24px;border-collapse:separate;">
<tr><td align="center" style="padding:19px 18px 14px;">
<img src="${image("Logo%20horizontal.png")}" width="180" alt="Pyramakerz" style="display:block;width:180px;max-width:100%;height:auto;border:0;color:#ff7414;font-weight:800;font-size:25px;">
</td></tr>
<tr><td style="padding:0 18px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
<tr><td width="50%" valign="middle"><div style="height:1px;background:#dce1e8;line-height:1px;font-size:1px;">&nbsp;</div></td>
<td align="center" valign="middle" nowrap="nowrap" style="padding:0 11px;white-space:nowrap;font-size:12px;line-height:16px;font-weight:800;letter-spacing:2.4px;color:#111827;"><strong>OPERATIONS ERP</strong></td>
<td width="50%" valign="middle"><div style="height:1px;background:#dce1e8;line-height:1px;font-size:1px;">&nbsp;</div></td></tr>
</table></td></tr>
<tr><td align="center" style="padding:19px 18px 0;line-height:0;font-size:0;">
<img src="${icon("erp-revision-cart-top.png")}" width="86" height="43" alt="" style="display:block;width:86px;height:43px;border:0;margin:0 auto;">
</td></tr>
<tr><td style="padding:0 17px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f7f8fa;border:1px solid #d8dde5;border-top:0;border-radius:17px;border-collapse:separate;">
<tr><td width="50%" style="border-top:1px solid #d8dde5;border-top-left-radius:16px;font-size:0;line-height:0;">&nbsp;</td><td width="86" align="center" style="width:86px;padding:0;line-height:0;font-size:0;">
<img src="${icon("erp-revision-cart-bottom.png")}" width="86" height="43" alt="" style="display:block;width:86px;height:43px;border:0;margin:0 auto;">
</td><td width="50%" style="border-top:1px solid #d8dde5;border-top-right-radius:16px;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td colspan="3" align="center" style="padding:10px 12px 14px;">
<div style="font-size:37px;line-height:1.1;font-weight:800;letter-spacing:-1.15px;color:#10151d;word-break:break-word;">${escapeHtml(order)}</div>
<div style="padding-top:9px;"><span style="display:inline-block;background:#ffebcf;color:#95460b;border-radius:24px;padding:7px 14px;font-size:14px;font-weight:700;line-height:1.2;">Returned for revision</span></div>
</td></tr>
</table>
</td></tr>
<tr><td style="padding:21px 19px 0;text-align:left;color:#111827;">
<p style="font-size:18px;font-weight:800;line-height:1.25;margin:0 0 8px;">Hello ${safeName},</p>
<p style="font-size:14px;line-height:1.5;margin:0;">Your order was returned by your supervisor. Please review the reason below.</p>
</td></tr>
<tr><td style="padding:18px 18px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#ffffff;border:1px solid #d8dde5;border-radius:14px;border-collapse:separate;">
<tr><td bgcolor="#39414b" style="background:#39414b;border-radius:13px 13px 0 0;padding:10px 15px;color:#ffffff;font-size:12px;line-height:1.3;font-weight:700;letter-spacing:.7px;">REASON FOR REVISION</td></tr>
<tr><td dir="auto" style="padding:13px 15px 15px;font-size:15px;line-height:1.5;font-weight:700;color:#111827;word-break:break-word;overflow-wrap:anywhere;">${safeReason}</td></tr>
</table>
</td></tr>
<tr><td align="center" style="padding:19px 17px 0;">
<a href="${safeTarget}" style="display:block;text-align:center;text-decoration:none;background:#07843e;color:#ffffff;border-radius:32px;padding:14px 12px;font-size:18px;line-height:1.15;font-weight:800;">Revise Order &nbsp;&#8594;</a>
</td></tr>
<tr><td style="padding:19px 18px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#dcfce9;border-radius:13px;border-collapse:separate;">
<tr><td width="39" valign="middle" align="center" style="padding:12px 6px 12px 10px;">
<img src="${icon("erp-revision-lock.png")}" width="22" height="25" alt="" style="display:block;width:22px;height:25px;border:0;margin:0 auto;">
</td>
<td valign="middle" style="padding:10px 12px 10px 0;color:#13251b;font-size:12px;line-height:1.45;">
<div style="border-left:2px solid #a7e6bf;padding-left:10px;">Edit access is enabled for this order only. After submitting, it returns to Under Supervision.</div>
</td></tr>
</table>
</td></tr>
<tr><td style="padding:18px 18px 0;"><div style="height:1px;background:#dce1e8;line-height:1px;font-size:1px;">&nbsp;</div></td></tr>
<tr><td align="center" style="padding:13px 12px 19px;font-size:11px;line-height:1.65;color:#5e6674;">
<strong style="font-size:12px;color:#111827;">Pyramakerz Technologies</strong><br>Operations ERP &nbsp;&middot;&nbsp; Automated Communication
</td></tr>
</table></td></tr></table>
</body></html>`;
  const text = [
    `Hello ${greeting},`, "", order, "Returned for revision", "",
    "Your order was returned by your supervisor. Please review the reason below.", "",
    "REASON FOR REVISION", reason, "", `Revise Order: ${target}`, "",
    "Edit access is enabled for this order only. After submitting, it returns to Under Supervision.",
    "", "Pyramakerz Technologies · Operations ERP · Automated Communication",
  ].join("\n");
  return { subject, html, text };
}
