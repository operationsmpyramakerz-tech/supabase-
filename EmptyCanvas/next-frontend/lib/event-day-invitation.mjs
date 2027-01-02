import { escapeInviteHtml, inviteDate, inviteUrl, validInviteId } from "./event-staffing-invite.mjs";
import { formatEventDateTime } from "./event-time-display.cjs";

export const normalizeInviteEmail = value => String(value ?? "").trim().toLowerCase();
export const validDayInviteEmail = value => typeof value === "string" && value.length <= 220 &&
  /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(value);
export const isDayInviteBody = request => /^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "") &&
  request.headers.get("sec-fetch-site") !== "cross-site";
export const dayInviteUrl = (origin,token) => {
  const url = new URL(inviteUrl(origin,token));
  url.pathname="/next/event-day-invitation";
  return url.href;
};

const clean = (value, max=240) => String(value ?? "").replace(/\s+/g," ").trim().slice(0,max);
const unique = values => [...new Set(values.filter(Boolean))];
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const localTime = value => formatEventDateTime(value, "");
const mapLocation = url => { try { const safe = new URL(url); return safe.protocol === "https:" && !safe.username && !safe.password ? safe.href : ""; } catch { return ""; } };

export function dayInviteDetails(event, day, agenda) {
  const slots = (Array.isArray(agenda?.slots) ? agenda.slots : []).slice(0,200)
    .filter(slot => timePattern.test(slot.start) && timePattern.test(slot.end))
    .map(slot => ({ start:slot.start, end:slot.end, label:clean(slot.label,80),
      stations:[] }));
  const projects = (Array.isArray(event.projects) ? event.projects : []).slice(0,50).map(p => clean(p.title,180));
  return {
    name:clean(event.eventName) || "Event", code:clean(event.eventCode,80), day:inviteDate(day),
    starts:localTime(event.eventStartDate), ends:localTime(event.eventEndDate),
    school:clean(event.organizationName), governorate:clean(event.governorate,120),
    mapUrl:mapLocation(event.locationUrl), slots, stations:unique(projects).slice(0,100),
  };
}

export function eligibleDayInviteRecipients(directory, history) {
  const blockedRows=history.filter(r=>r.delivery!=="not_sent" || r.reply!=="pending");
  const blockedIds=new Set(blockedRows.map(r=>r.member_id));
  const blockedEmails=new Set(blockedRows.map(r=>normalizeInviteEmail(r.email)));
  const seen=new Set();
  return directory.flatMap(r => {
    const email=normalizeInviteEmail(r.email);
    if(!validInviteId(r.id) || !validDayInviteEmail(email) || blockedIds.has(r.id) ||
       blockedEmails.has(email) || seen.has(email)) return [];
    seen.add(email);
    return [{id:r.id,name:clean(r.name) || "Team member",email}];
  });
}

export function dayInviteEmail(details, recipient, url) {
  if(details.unified) {
    const esc=escapeInviteHtml;
    const subject=`Event invitation: ${details.name}`;
    const place=[details.school,details.governorate].filter(Boolean).join(" · ");
    const schedule=[details.starts,details.ends].filter(Boolean).join(" – ");
    const instruction="Sign in to the Event Team, open the event in your agenda and choose your preferred role. You can see the available roles and fee per person before accepting.";
    const text=[subject,details.code,place,schedule,instruction,url].filter(Boolean).join("\n\n");
    const html=`<div style="max-width:430px;margin:auto;font-family:Arial,sans-serif;color:#121722;border:1px solid #e4e6eb;border-radius:18px;overflow:hidden"><div style="background:#121722;color:#fff;text-align:center;font-weight:bold;padding:17px">OPERATIONS ERP</div><div style="padding:24px"><div style="font-size:12px;color:#b6500b;font-weight:bold">EVENT INVITATION</div><h2 style="margin:8px 0">${esc(details.name)}</h2><div style="font-size:13px;color:#646b78">${esc(details.code)}</div><hr style="border:0;border-top:1px solid #eee;margin:16px 0"><p>${esc(place)}</p><p>${esc(schedule)}</p><p>${esc(instruction)}</p><p style="text-align:center"><a href="${esc(url)}" style="display:inline-block;background:#e65c04;color:white;text-decoration:none;border-radius:24px;padding:13px 25px;font-weight:bold">Open Event Team</a></p></div><div style="padding:12px;background:#f3f4f6;text-align:center;font-size:11px;color:#646b78">Automated ERP notification</div></div>`;
    return {to:recipient.email,subject,text,html};
  }
  const subject = `Event invitation: ${details.name} · ${details.day}${details.roleLabel ? " · "+details.roleLabel : ""}`;
  const lead = `Can you join ${details.name} on ${details.day}${details.roleLabel ? " as part of the "+details.roleLabel+" team" : ""}?`;
  const site = [details.school,details.governorate].filter(Boolean).join(" · ");
  const window = details.starts ? `Event schedule: ${details.starts}${details.ends ? " – "+details.ends : ""} (Cairo)` : "";
  const instruction = "Open your personal invitation to see the stations and agenda, and accept or decline. Accepting confirms your availability, not a station assignment.";
  const text = [`Hi ${recipient.name},`,lead,site,window,instruction,url,"Please do not forward this personal link."].filter(Boolean).join("\n\n");
  const esc=escapeInviteHtml;
  const html=`<div style="font-family:Arial,sans-serif;line-height:1.55;color:#171717;max-width:540px;margin:auto"><h2>${esc(subject)}</h2><p>Hi ${esc(recipient.name)},</p><p>${esc(lead)}</p>${site ? `<p>${esc(site)}</p>` : ""}${window ? `<p>${esc(window)}</p>` : ""}<p>${esc(instruction)}</p><p><a href="${esc(url)}" style="display:inline-block;background:#151515;color:white;padding:10px 16px;border-radius:8px;text-decoration:none">Open invitation</a></p><small>Please do not forward this personal link.</small></div>`;
  return {to:recipient.email,subject,text,html};
}
