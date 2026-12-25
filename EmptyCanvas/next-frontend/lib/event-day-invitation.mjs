import { escapeInviteHtml, inviteDate, inviteUrl, validInviteId } from "./event-staffing-invite.mjs";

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
const format = new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"});
const localTime = value => { try { return value ? format.format(new Date(value)) : ""; } catch { return ""; } };
const mapLocation = url => { try { const safe = new URL(url); return safe.protocol === "https:" && !safe.username && !safe.password ? safe.href : ""; } catch { return ""; } };

export function dayInviteDetails(event, day, agenda) {
  const slots = (Array.isArray(agenda?.slots) ? agenda.slots : []).slice(0,200)
    .filter(slot => timePattern.test(slot.start) && timePattern.test(slot.end))
    .map(slot => ({ start:slot.start, end:slot.end, label:clean(slot.label,80),
      stations:unique((Array.isArray(slot.stations) ? slot.stations : []).slice(0,50).map(item => clean(item.title,180))) }));
  const projects = (Array.isArray(event.projects) ? event.projects : []).slice(0,50).map(p => clean(p.title,180));
  return {
    name:clean(event.eventName) || "Event", code:clean(event.eventCode,80), day:inviteDate(day),
    starts:localTime(event.eventStartDate), ends:localTime(event.eventEndDate),
    school:clean(event.organizationName), governorate:clean(event.governorate,120),
    mapUrl:mapLocation(event.locationUrl), slots, stations:unique([...projects,...slots.flatMap(s => s.stations)]).slice(0,100),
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
