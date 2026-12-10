const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const validInviteToken = token => typeof token === "string" && tokenPattern.test(token);
export const validInviteId = id => typeof id === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id);
export function escapeInviteHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
export function inviteUrl(origin, token) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.username || url.password || !validInviteToken(token)) throw new Error("Invalid event invitation URL.");
  return new URL("/next/staffing-invitation#" + token, url.origin).href;
}
const dateFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const clock = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
export function inviteDate(value) {
  try { return dateFormat.format(new Date(value + "T00:00:00Z")); } catch { return ""; }
}
export function inviteTime(value) {
  try { return clock.format(new Date("2000-01-01T" + String(value).slice(0,5) + ":00Z")); } catch { return ""; }
}
export function inviteDetails(row) {
  const role = { instructor: "Instructor", usher: "Usher", organizer: "Organizer" }[row.role] || "Team member";
  return [
    row.event || "Event",
    [role, row.station].filter(Boolean).join(" · "),
    [inviteDate(row.day), [inviteTime(row.start), inviteTime(row.end)].filter(Boolean).join(" to ") + " (Cairo)"].filter(Boolean).join(" · "),
    [row.venue, row.governorate].filter(Boolean).join(" · "),
  ].filter(Boolean);
}
export function renderStaffingInviteEmail(row, url) {
  const details = inviteDetails(row);
  const e = escapeInviteHtml;
  const hello = "Hello " + (row.name || "there") + ",";
  const intro = "You’re invited to work a shift with the Pyramakerz events team.";
  const note = "Use this private, time-limited link to accept or decline. You don’t need an ERP account.";
  return {
    to: row.email,
    subject: "Your Pyramakerz event staffing invitation",
    text: [hello, "", intro, "", ...details, "", note, url].join("\n"),
    html: '<div style="font:15px/1.55 Arial,sans-serif;color:#16181d;border:1px solid #e1e5eb;border-radius:14px;max-width:540px;margin:12px auto;padding:22px"><p style="font-size:12px;font-weight:bold;letter-spacing:1px">OPERATIONS HUB</p><h2>Your event staffing invitation</h2><p>' + e(hello) + '</p><p>' + e(intro) + '</p><div style="background:#f4f5f7;padding:12px;border-radius:8px">' + details.map(s => '<div>' + e(s) + '</div>').join("") + '</div><p>' + e(note) + '</p><p><a style="display:inline-block;padding:11px 16px;background:#20232a;color:#fff;border-radius:8px;text-decoration:none" href="' + e(url) + '">View shift and respond</a></p></div>',
  };
}
