import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../../lib/products-auth";
import { directPageMutationAccess } from "../../../../../lib/order-action-auth";
import { featureGate } from "../../../../../lib/feature-permissions-server";
import { getEvent } from "../../../../../lib/events-data";
import { rpc } from "../../../../../lib/supabase-rest";
import { validStaffingDay } from "../../../../../lib/event-staffing.mjs";
import { paymentSheetRows } from "../../../../../lib/event-staffing-payouts.mjs";
import { renderEventStaffingPayoutPdf } from "../../../../../lib/event-staffing-payout-pdf.cjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const PAGES = ["Event Calendar"];
const cache = { "Cache-Control": "private, no-store" };
const json = (body, status = 200) => NextResponse.json(body, { status, headers: cache });
const error = (message, status) => json({ ok: false, error: message }, status);
const statusBySql = { "22023":400, "23514":409, "23P01":409, P0002:404 };
const accountingActions = ["approve-present","approve-late","reopen","mark-paid"];
function safeId(value) {
  return typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

async function handle(request, params, write) {
  const gate = await getDirectAccountGate(PAGES);
  if (!gate.ok) return error(gate.error || "Authentication required.", gate.status || 503);
  for (const permission of ["events.calendar.view","events.team.payout_view"]) {
    if (!featureGate(gate, permission).ok) return error("Event payout access is not allowed.",403);
  }
  const canPrepare = directPageMutationAccess(gate.account, PAGES) === true && featureGate(gate,"events.team.payout_prepare").ok;
  const canAccount = featureGate(gate,"events.team.payout_accounts").ok;
  const id = (await params)?.id;
  const url = new URL(request.url);
  if (write && (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "") || request.headers.get("sec-fetch-site") === "cross-site"))
    return error("Invalid payout request.",400);
  const body = write ? await request.json().catch(() => null) : null;
  const day = write ? body?.day : url.searchParams.get("day");
  if (!safeId(id) || !validStaffingDay(day)) return error("Choose a valid event and date.",400);
  try {
    const event = await getEvent(id);
    if (!event) return error("Event not found.",404);
    const from = String(event.eventStartDate || "").slice(0,10);
    const to = String(event.eventEndDate || event.eventStartDate || "").slice(0,10);
    if (!from || day < from || day > to) return error("Pick a date within the event.",400);
    const open = !event.isArchived && event.status !== "cancelled";
    if (write) {
      if (!open) return error("This event is read-only.",409);
      const action = body?.action;
      if (action !== "rate" && !accountingActions.includes(action)) return error("Invalid payout action.",400);
      if (!(action === "rate" ? canPrepare : canAccount)) return error("The required payout permission is not enabled.",403);
      const actor = String(gate.memberId || gate.account.userSupabaseId || gate.account.teamMemberId || gate.account.id || "").slice(0,120);
      if (!actor) return error("Your account is missing an identifier.",403);
      const result = await rpc("erp_event_staffing_payout_write_v1", { p_event:event.id,p_date:day,p_action:action,p_payload:body.payload || {},p_actor:actor }, { attempts:1 });
      return json({ ok:true,saved:result?.saved });
    }
    const pdf = url.searchParams.get("format") === "pdf";
    if (pdf && (!(canPrepare || canAccount) || !open)) return error("This payment sheet cannot be printed.",403);
    const rows = await rpc("erp_event_staffing_payout_read_v1", { p_event:event.id,p_date:day }, { attempts:1 });
    if (!pdf) return json({ ok:true,rows,canPrepare:open && canPrepare,canAccount:open && canAccount,canPrint:open && (canPrepare || canAccount) });
    const printable = paymentSheetRows(rows);
    if (!printable.length) return error("No approved unpaid rows are ready to print.",409);
    const bytes = await renderEventStaffingPayoutPdf({ eventName:event.eventName, eventCode:event.eventCode,day,rows:printable });
    return new Response(new Uint8Array(bytes), { headers:{ ...cache,
      "Content-Type":"application/pdf","X-Content-Type-Options":"nosniff",
      "Content-Disposition":`attachment; filename="Event-Payment-Sheet-${day}.pdf"` } });
  } catch (err) {
    const code = err?.details?.code || err?.code;
    if (Object.hasOwn(statusBySql,code)) return error(err.message,statusBySql[code]);
    if (["42P01","42883","PGRST202","PGRST205"].includes(code)) return error("Run the Event Payouts SQL update first.",503);
    return error("The payout request could not be completed. Try again.",502);
  }
}
export async function GET(request,{params}) { return handle(request,params,false); }
export async function POST(request,{params}) { return handle(request,params,true); }
