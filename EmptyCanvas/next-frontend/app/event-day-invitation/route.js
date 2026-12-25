import { getEvent } from "../../lib/events-data";
import { isDayInviteBody } from "../../lib/event-day-invitation.mjs";
import { hashDayInvitation, readDayInvitationDetails } from "../../lib/event-day-invitation-server";
import { rpc } from "../../lib/supabase-rest";
import { validInviteToken } from "../../lib/event-staffing-invite.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Event invitation · Operations Hub</title>
<link rel="stylesheet" href="/next/css/event-staffing-invite-public-v1.css">
<script src="/next/event-day-invitation-client-v1.js?v=role-details-20261225" defer></script></head>
<body><main aria-labelledby="event-title">
<header>OPERATIONS HUB</header><section>
<p class="kicker">EVENT INVITATION</p><h1 id="event-title">Event invitation</h1>
<p id="state" role="status" aria-live="polite">Loading your invitation…</p>
<div id="details" hidden><div class="shift"><strong id="date"></strong><p id="place"></p><p id="schedule"></p><p id="role" hidden></p>
<p><a id="location" rel="noopener noreferrer" target="_blank" hidden>Open map</a></p></div>
<h2>Stations</h2><ul id="stations"></ul><h2>Agenda · Cairo time</h2><ul id="agenda"></ul></div>
<div class="actions" id="actions" hidden><button type="button" id="decline">Decline invitation</button><button type="button" id="accept">Accept invitation</button></div>
<button id="retry" type="button" hidden>Try again</button>
<noscript><p>Enable JavaScript to view the details and respond to the invitation.</p></noscript>
</section></main></body></html>`;
export function GET() {
  return new Response(html, { headers: { ...headers, "Content-Type": "text/html; charset=UTF-8" } });
}
const json = (body, status = 200) => Response.json(body, { status, headers });

async function readPayload(request) {
  if (!isDayInviteBody(request) || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let raw = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512) { await reader.cancel(); return null; }
      raw += decoder.decode(value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode());
  } catch { return null; }
  finally { reader.releaseLock(); }
}

export async function POST(request) {
  const body = await readPayload(request);
  if (!validInviteToken(body?.token) || ![null, "accepted", "declined"].includes(body?.reply)) return json({ ok: false }, 400);
  const hash = hashDayInvitation(body.token);
  try {
    const read = reply => rpc("erp_event_day_invite_reply_v2",{p_hash:hash,p_reply:reply},{attempts:1});
    const row = await read(null);
    if (!row) return json({ok:false},404);
    const event = await getEvent(row.eventId);
    if(!event || event.isArchived || event.status==="cancelled") return json({ok:false},404);
    const details = await readDayInvitationDetails(event,row.day);
    const result = body.reply ? await read(body.reply) : row;
    if(!result) return json({ok:false},404);
    return json({ok:true,reply:result.reply,details:{...details,roleLabel:row.roleLabel || null}});
  } catch { return json({ok:false},503); }
}
