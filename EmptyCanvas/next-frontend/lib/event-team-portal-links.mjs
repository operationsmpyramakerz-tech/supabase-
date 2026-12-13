import { escapeInviteHtml, validInviteToken } from "./event-staffing-invite.mjs";

export function normalizePortalEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 220 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : "";
}

export function eventTeamLinkEmail({ recipient, kind, token, origin }) {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password || !validInviteToken(token) ||
    !normalizePortalEmail(recipient) || !["reset", "email"].includes(kind)) throw new Error("Invalid Event Team email link.");
  const link = new URL("/next/event-team/join/instructor", base.origin);
  link.hash = kind + "=" + token;
  const title = kind === "reset" ? "Reset your Event Team password" : "Confirm your Event Team email";
  const description = "This private link works once and expires in 30 minutes. If you did not request it, ignore this email.";
  return {
    to: recipient,
    subject: title,
    text: [title, link.href, description].join("\n\n"),
    html: '<div style="font:16px Arial;color:#171717"><h2>' + title +
      '</h2><p><a href="' + escapeInviteHtml(link.href) + '">' + title + '</a></p><p>' + description + '</p></div>',
  };
}
