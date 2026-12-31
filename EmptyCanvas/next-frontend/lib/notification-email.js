import "server-only";

import { smtpConfigured, sendNotificationViaSmtp, smtpFailureReason } from "./notification-smtp";
import { renderOrderRevisionEmail } from "./order-revision-email-template";

// Shared transport and safe responsive HTML templates for ERP notifications.
function htmlEscape(input) {
  return String(input ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[char]));
}

function validEmail(input) {
  const address = String(input || "").trim();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address) && address.length <= 250 ? address : "";
}

// Use the same configured HTTPS origin and known production fallback as
// the existing invitation and revision emails. Never use a message's host.
const NOTIFICATION_FALLBACK_ORIGIN = "https://operation.propyramakerz.com";
const EMAIL_THEMES = Object.freeze({
  request: { label:"Request Products", category:"Orders", heading:"New order awaiting approval", accent:"#15803d", soft:"#eaf8ee", button:"#15803d", buttonText:"#fff" },
  withdraw: { label:"Withdraw Products", category:"Orders", heading:"New withdrawal awaiting approval", accent:"#b91c1c", soft:"#fef2f2", button:"#b91c1c", buttonText:"#fff" },
  maintenance: { label:"Request Maintenance", category:"Maintenance", heading:"Maintenance approval required", accent:"#a16207", soft:"#fffbeb", button:"#f2b705", buttonText:"#151719" },
  generic: { category:"System", accent:"#dc6714", soft:"#fff1e4", button:"#ff7815", buttonText:"#fff" },
});
function notificationPublicOrigin() {
  for (const candidate of [process.env.ERP_PUBLIC_URL, process.env.ERP_PUBLIC_APP_URL, process.env.NEXT_PUBLIC_APP_URL, process.env.NEXT_PUBLIC_SITE_URL, NOTIFICATION_FALLBACK_ORIGIN]) {
    try {
      const parsed = new URL(String(candidate || "").trim());
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) return parsed.origin;
    } catch { /* Try the next trusted application setting. */ }
  }
  return NOTIFICATION_FALLBACK_ORIGIN;
}
function notificationTarget(url, origin) {
  try {
    const target = new URL(String(url || "/next/notifications"), origin);
    return target.protocol === "https:" && target.origin === origin && !target.username && !target.password ? target : null;
  } catch { return null; }
}
function orderThemeKey(value) {
  const normalized = String(value || "").toLowerCase().replace(/[^a-z]/g, "");
  if (normalized === "requestproducts") return "request";
  if (["withdrawproducts","withdrawalproducts","requestwithdrawal"].includes(normalized)) return "withdraw";
  if (["requestmaintenance","maintenanceorders","maintenance"].includes(normalized)) return "maintenance";
  return "";
}
function compactOrderNotice({subject, message, category, target}) {
  // The existing, access-checked V464 queue writes this exact envelope from
  // the actual order owner and order type. Match the exact linked order too:
  // no guessing from the recipient name, free-form messages, or other URLs.
  if (subject !== "New order awaiting approval" || !/^orders?$/i.test(category) ||
      !target || target.pathname !== "/next/orders-review" || target.searchParams.getAll("q").length !== 1) return null;
  const match = /^([\s\S]{1,200}) submitted (ORD-[1-9][0-9]{0,9}) \(([^()\r\n]{1,80})\)\. Your approval is required\.$/.exec(message);
  if (!match || target.searchParams.get("q") !== match[2]) return null;
  const theme = orderThemeKey(match[3]);
  const owner = match[1].trim();
  if (!theme || !owner) return null;
  return { owner, order:match[2], theme, type:EMAIL_THEMES[theme].label };
}
export function renderNotificationEmail({ name, title, body, url, category = "System" } = {}) {
  const greeting = String(name || "Team Member").trim().slice(0,100) || "Team Member";
  const subject = String(title || "Operations update").trim().slice(0,160) || "Operations update";
  const message = String(body || "You have a new ERP update.").trim().slice(0,1600);
  const categoryLabel = String(category || "System").trim().slice(0,60) || "System";
  const origin = notificationPublicOrigin();
  const target = notificationTarget(url, origin);
  const order = compactOrderNotice({subject,message,category:categoryLabel,target});
  const pathType = /^\/next\/orders\/(request-products|withdraw-products|request-maintenance)(?:\/|$)/.exec(target?.pathname || "")?.[1];
  const themeKey = order?.theme || orderThemeKey(pathType) || (/^maintenance$/i.test(categoryLabel) ? "maintenance" : "generic");
  const theme = EMAIL_THEMES[themeKey];
  const asset = file => htmlEscape(`${origin}/next/email-assets/notification/v1/${file}`);
  const heading = order ? theme.heading : subject;
  const label = order ? theme.category : categoryLabel;
  const messageHtml = order ? `Hello <strong style="color:#151719;">${htmlEscape(greeting)}</strong>, your approval is required.`
    : `Hello <strong style="color:#151719;">${htmlEscape(greeting)}</strong>,<br>${htmlEscape(message).replace(/\r\n|\r|\n/g,"<br>")}`;
  const details = order ? `<tr><td style="padding:11px 16px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f6f8fb;border:1px solid #e2e7ef;border-radius:10px;border-collapse:separate;"><tr>
<td width="48%" style="padding:9px 12px;word-break:break-word;"><div style="font-size:16px;font-weight:800;color:#151719;line-height:1.2;">${htmlEscape(order.order)}</div><div style="height:1px;line-height:1px;font-size:1px;background:#e0e5ec;margin:6px 5px 5px 0;">&nbsp;</div><div dir="auto" style="font-size:12px;font-weight:700;line-height:1.3;color:#566375;overflow-wrap:anywhere;">${htmlEscape(order.owner)}</div></td>
<td align="right" valign="middle" style="padding:9px 12px 9px 0;word-break:break-word;"><div style="font-size:10px;font-weight:700;line-height:1.3;color:#647184;">Order type</div><div style="padding-top:4px;font-weight:800;font-size:13px;line-height:1.2;color:#151719;">${htmlEscape(order.type)}</div></td>
</tr></table></td></tr>` : "";
  const buttonLabel = order ? "Open Orders Review" : "Open ERP";
  const link = target ? `<tr><td align="center" style="padding:12px 16px 14px;"><a href="${htmlEscape(target.href)}" style="display:block;background:${theme.button};border-radius:23px;color:${theme.buttonText};text-decoration:none;font-size:13px;font-weight:800;padding:10px 12px;line-height:1.25;text-align:center;">&#10140;&nbsp; ${buttonLabel}</a></td></tr>`
    : `<tr><td style="height:14px;line-height:14px;font-size:1px;">&nbsp;</td></tr>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f1f3f8;color:#151719;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f1f3f8;"><tr><td align="center" style="padding:12px 10px;">
<table width="500" role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:500px;border:1px solid #e1e5eb;border-radius:17px;background:#fff;overflow:hidden;border-collapse:separate;">
<tr><td style="padding:0;">
<table width="100%" role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
<tr><td valign="middle" style="padding:11px 0 10px 16px;"><img src="${asset("logo-black.png")}" width="155" alt="Pyramakerz" style="display:block;width:155px;max-width:100%;height:auto;border:0;color:#151719;font-weight:800;"></td>
<td align="right" valign="top" width="86"><img src="${asset(themeKey+"-top.png")}" width="86" alt="" style="display:block;width:86px;height:auto;border:0;"></td></tr>
<tr><td colspan="2" align="center" style="padding:0 10px 8px;color:#5d6778;font-size:8px;line-height:1.3;letter-spacing:2px;font-weight:700;text-align:center;">OPERATIONS ERP</td></tr>
</table></td></tr>
<tr><td style="height:1px;line-height:1px;background:#e8ebf1;font-size:1px;">&nbsp;</td></tr>
<tr><td style="padding:14px 16px 0;">
<table width="100%" role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
<tr><td width="47" valign="middle" style="padding:0 11px 0 0;vertical-align:middle;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;"><tr><td width="43" height="43" align="center" valign="middle" style="width:43px;height:43px;background:${theme.soft};border-radius:11px;font-size:0;"><img src="${asset(themeKey+"-icon.png")}" width="25" height="25" alt="" style="display:block;width:25px;height:25px;border:0;"></td></tr></table>
</td><td valign="middle" style="vertical-align:middle;word-break:break-word;"><div style="font-size:9px;letter-spacing:1.15px;color:${theme.accent};font-weight:800;line-height:1.3;text-transform:uppercase;">${htmlEscape(label.toUpperCase())} NOTIFICATION</div><div dir="auto" style="padding-top:4px;font-size:17px;line-height:1.25;font-weight:800;letter-spacing:-.25px;color:#151719;">${htmlEscape(heading)}</div></td></tr>
</table></td></tr>
<tr><td dir="auto" style="padding:12px 16px 0;color:#374151;font-size:13px;line-height:1.55;word-break:break-word;overflow-wrap:anywhere;">${messageHtml}</td></tr>
${details}
${link}
<tr><td style="height:1px;line-height:1px;background:#e8ebf1;font-size:1px;">&nbsp;</td></tr>
<tr><td style="padding:0;">
<table width="100%" role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;"><tr><td width="56" style="width:56px;">&nbsp;</td><td align="center" valign="middle" style="font-size:9px;line-height:1.35;color:#6b7280;padding:9px 0;text-align:center;">Automated ERP notification</td><td width="56" align="right" valign="bottom"><img src="${asset(themeKey+"-bottom.png")}" width="56" alt="" style="display:block;width:56px;height:auto;border:0;"></td></tr></table>
</td></tr></table></td></tr></table></body></html>`;
  const plainText = [`Hello ${greeting},`, "", subject, "", message, "", target ? `Open: ${target.href}` : "", "", "Automated ERP notification"].join("\n");
  return { subject, html, text: plainText };
}

async function sendRenderedEmail({ to, id, email } = {}) {
  const recipient = validEmail(to);
  if (!recipient) return { ok: false, skipped: true, reason: "no-email-address" };
  // Prefer the company's SMTP account when configured. Never fall
  // back to another provider after an SMTP attempt: an ambiguous network
  // failure could otherwise produce two copies of the same notification.
  if (smtpConfigured()) {
    try {
      return await sendNotificationViaSmtp({ to: recipient, ...email });
    } catch (error) {
      console.error("Notification SMTP delivery failed:", smtpFailureReason(error));
      return { ok: false, provider: "smtp", reason: smtpFailureReason(error) };
    }
  }
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  const sender = String(process.env.ERP_NOTIFICATION_FROM_EMAIL || process.env.RESEND_FROM_EMAIL || process.env.PASSWORD_RECOVERY_FROM_EMAIL || "").trim();
  if (!apiKey || !sender) return { ok: false, skipped: true, reason: "email-provider-not-configured" };
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  // Resend deduplicates the same event/member pair when the caller retries it.
  if (id) headers["Idempotency-Key"] = `erp-notification/${String(id).replace(/[^a-zA-Z0-9:_-]/g, "-").slice(0, 170)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const result = await fetch("https://api.resend.com/emails", {
      method: "POST", headers,
      body: JSON.stringify({ from: sender, to: recipient, ...email }),
      signal: controller.signal,
    });
    const response = await result.json().catch(() => ({}));
    if (!result.ok) return { ok: false, reason: "provider-rejected", status: result.status };
    return { ok: true, provider: "resend", messageId: String(response.id || "") };
  } catch { return { ok: false, reason: "provider-unavailable" }; }
  finally { clearTimeout(timeout); }
}


export async function sendNotificationEmail({ to, id, ...message } = {}) {
  const revision = message.orderRevision ? renderOrderRevisionEmail(message) : null;
  return sendRenderedEmail({ to, id, email: revision || renderNotificationEmail(message) });
}

export function renderNotificationDigestEmail({ name, frequency = "daily", items = [] } = {}) {
  const selected = Array.isArray(items) ? items.slice(0, 15) : [];
  const title = frequency === "weekly" ? "Your weekly ERP summary" : "Your daily ERP summary";
  const safeName = htmlEscape(String(name || "Team Member").slice(0, 100));
  const origin = String(process.env.ERP_PUBLIC_URL || "").trim();
  let validOrigin = "";
  try { const parsed = new URL(origin); if (parsed.protocol === "https:") validOrigin = parsed.origin; }
  catch { /* No trusted app URL configured. */ }
  const htmlItems = selected.map(item => {
    const title = htmlEscape(String(item.title || "ERP update").slice(0, 180));
    const body = htmlEscape(String(item.body || "").slice(0, 350));
    const label = htmlEscape(String(item.category || "update").slice(0, 40).toUpperCase());
    let link = "";
    if (validOrigin && String(item.url || "").startsWith("/next/")) {
      try {
        const target = new URL(item.url, validOrigin);
        if (target.origin === validOrigin) link = `<a href="${htmlEscape(target.href)}" style="color:#ea580c;text-decoration:none;font-weight:700;font-size:12px;">Open update →</a>`;
      } catch {}
    }
    return `<tr><td style="padding:17px 0;border-bottom:1px solid #ededed;"><div style="font-size:10px;font-weight:800;letter-spacing:1px;color:#ea580c;">${label}</div><div style="margin-top:6px;font-size:15px;font-weight:800;color:#18181b;">${title}</div><div style="margin:7px 0;font-size:13px;line-height:1.55;color:#52525b;">${body}</div>${link}</td></tr>`;
  }).join("");
  const summaryLink = validOrigin ? `<a href="${validOrigin}/next/notifications" style="display:inline-block;margin-top:20px;padding:13px 18px;background:#171717;color:#fff;text-decoration:none;border-radius:10px;font-size:13px;font-weight:800;">View notification center →</a>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#f5f5f5;margin:0;padding:24px 10px;color:#171717;font-family:Arial,Helvetica,sans-serif;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;margin:auto;"><tr><td style="padding:0 5px 18px;font-size:20px;font-weight:900;">PYRA<span style="color:#f97316;">MAKERZ</span><div style="font-size:10px;letter-spacing:1.5px;color:#737373;margin-top:4px;">OPERATIONS ERP</div></td></tr><tr><td style="background:#fff;border-radius:18px;border:1px solid #eaeaea;padding:26px;"><div style="color:#ea580c;font-size:11px;font-weight:800;letter-spacing:1.4px;">NOTIFICATION DIGEST</div><h1 style="font-size:23px;margin:12px 0;">${title}</h1><p style="font-size:14px;color:#52525b;">Hello ${safeName}, here are ${selected.length} updates from your ERP.</p><table width="100%" cellpadding="0" cellspacing="0" role="presentation">${htmlItems}</table>${summaryLink}</td></tr><tr><td style="padding:16px 5px;text-align:center;font-size:11px;line-height:1.6;color:#71717a;">Pyramakerz Technologies · Automated ERP summary<br>Change notification preferences from your User Profile.</td></tr></table></body></html>`;
  const text = [title, `Hello ${String(name || "Team Member").slice(0, 100)},`, "", ...selected.flatMap(item => [String(item.category || "Update"), String(item.title || "ERP update"), String(item.body || ""), ""]), validOrigin ? `${validOrigin}/next/notifications` : "", "Manage notifications from User Profile."].join("\n");
  return { subject: title, html, text };
}

export async function sendNotificationDigestEmail({ to, id, ...message } = {}) {
  return sendRenderedEmail({ to, id, email: renderNotificationDigestEmail(message) });
}
