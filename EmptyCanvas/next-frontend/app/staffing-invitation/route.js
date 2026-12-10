import { createHash } from "node:crypto";
import { rpc } from "../../lib/supabase-rest";
import { inviteDetails, validInviteToken } from "../../lib/event-staffing-invite.mjs";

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
<title>Event staffing invitation · Operations Hub</title>
<link rel="stylesheet" href="/next/css/event-staffing-invite-public-v1.css">
<script src="/next/staffing-invite-client-v1.js" defer></script></head>
<body><main aria-labelledby="event-title">
<header>OPERATIONS HUB</header><section>
<p class="kicker">EVENT STAFFING</p><h1 id="event-title">Shift invitation</h1>
<p id="state" role="status" aria-live="polite">Loading your invitation…</p>
<div class="shift" id="details" hidden><strong id="placement"></strong><p id="schedule"></p><p id="venue"></p></div>
<div class="actions" id="actions" hidden><button type="button" id="decline">Decline</button><button type="button" id="accept">Accept invitation</button></div>
<button type="button" id="retry" hidden>Try again</button>
<noscript><p>Enable JavaScript to respond to the invitation.</p></noscript>
</section></main></body></html>`;
export function GET() {
  return new Response(html, { headers: { ...headers, "Content-Type": "text/html; charset=UTF-8" } });
}
const json = (body, status = 200) => Response.json(body, { status, headers });

async function readPayload(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "") || !request.body) return null;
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
  if (!validInviteToken(body?.token) || ![null, "confirmed", "declined"].includes(body?.reply)) return json({ ok: false }, 400);
  const hash = createHash("sha256").update(body.token).digest("hex");
  try {
    const row = await rpc("erp_event_staffing_invite_reply_v1", { p_hash: hash, p_reply: body.reply }, { attempts: 1 });
    if (!row || !["pending","confirmed","declined"].includes(row.response)) return json({ ok: false }, 404);
    if (row.response !== "pending") return json({ ok: true, response: row.response });
    const [event, placement, schedule, venue] = inviteDetails(row);
    return json({ ok: true, response: "pending", event, placement, schedule, venue: venue || "" });
  } catch { return json({ ok: false }, 503); }
}
