import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../../lib/products-auth";
import { directPageMutationAccess } from "../../../../../lib/order-action-auth";
import { featureGate } from "../../../../../lib/feature-permissions-server";
import { getEvent } from "../../../../../lib/events-data";
import { assertEventRequestScope } from "../../../../../lib/event-request-scope";
import { rpc } from "../../../../../lib/supabase-rest";
import { normalizeBudgetLines } from "../../../../../lib/event-budget.mjs";
import budgetPdf from "../../../../../lib/event-budget-pdf.cjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const privateHeaders = { "Cache-Control":"private, no-store" };
const json = (value,status=200) => NextResponse.json(value,{ status,headers:privateHeaders });
const fail = (error,status) => json({ok:false,error},status);
const requestsPage = ["Event Requests"];

async function handle(request,context,writing=false) {
  try {
    const calendar = featureGate(await getDirectAccountGate(["Event Calendar"]),"events.calendar.view");
    if (!calendar.ok) return fail("Event Calendar access is required.",calendar.status || 403);
    const access = featureGate(await getDirectAccountGate(requestsPage),"events.requests.view");
    if (!access.ok) return fail("Event Requests access is required.",access.status || 403);
    const event = await getEvent((await context.params)?.id);
    if (!event) return fail("Event not found.",404);
    await assertEventRequestScope(access.account,"events.requests.view",event);
    const report = !writing && new URL(request.url).searchParams.get("format") === "pdf";
    const inEditRole = featureGate(access,"events.requests.edit").ok && directPageMutationAccess(access.account,requestsPage) === true;
    const editable = inEditRole && !event.isArchived && event.status !== "cancelled";
    let canEdit = editable;
    let canExport = featureGate(access,"events.requests.pdf").ok;
    if (canEdit) {
      try { await assertEventRequestScope(access.account,"events.requests.edit",event); }
      catch (err) { if (err.status !== 403) throw err; canEdit = false; }
    }
    if (canExport) {
      try { await assertEventRequestScope(access.account,"events.requests.pdf",event); }
      catch (err) { if (err.status !== 403) throw err; canExport = false; }
    }
    if (writing) {
      if (!canEdit) return fail(inEditRole && !editable ? "This event budget is read-only." : "Budget edit access is required.",inEditRole && !editable ? 409 : 403);
      if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "") || request.headers.get("sec-fetch-site") === "cross-site")
        return fail("Invalid budget request.",400);
      const source = await request.text();
      if (source.length > 40000) return fail("Budget is too large.",413);
      let payload,lines;
      try {
        payload = JSON.parse(source);
        if (!payload || (payload.revision !== null && !(typeof payload.revision === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(payload.revision)))) {
          throw new Error("Reload the budget before saving.");
        }
        lines = normalizeBudgetLines(payload.lines);
      } catch (err) { return fail(err instanceof SyntaxError ? "Invalid budget request." : err.message,400); }
      const actor = String(access.memberId || access.account.teamMemberId || access.account.userSupabaseId || access.account.id || "").slice(0,120);
      if (!actor) return fail("Verified member identity is required.",403);
      const data = await rpc("erp_event_budget_save_v1",{p_event:event.id,p_revision:payload.revision,p_lines:lines,p_actor:actor},{attempts:1});
      return json({...data,ok:true,canEdit,canExport});
    }
    if (report && !canExport) return fail("Budget PDF access is required.",403);
    const data = await rpc("erp_event_budget_read_v1",{p_event:event.id},{attempts:1});
    if (!report) return json({...data,ok:true,canEdit,canExport});
    if (!data.lines.length) return fail("Add and save budget items before downloading.",409);
    const pdf = await budgetPdf.renderEventBudgetPdf(event,data.lines);
    const code = String(event.eventCode || event.id).replace(/[^a-zA-Z0-9_-]/g,"").slice(0,70) || "event";
    return new Response(new Uint8Array(pdf),{headers:{...privateHeaders,"Content-Type":"application/pdf","Content-Disposition":`attachment; filename="${code}-budget.pdf"`}});
  } catch (err) {
    const code = err?.details?.code || err?.code;
    if (["42P01","42883","PGRST202","PGRST205"].includes(code)) return fail("Apply the Event Budget SQL update first.",503);
    if (code === "40001") return fail("Budget changed in another session. Copy any unsaved changes, then reload the budget.",409);
    if (code === "23514") return fail("This event budget is read-only.",409);
    if (code === "P0002") return fail("Event not found.",404);
    if (code === "22023") return fail("Invalid budget items.",400);
    if ([403,404,503].includes(err?.status)) return fail(err.status === 503 ? "Budget access could not be verified." : "Budget access is not allowed.",err.status);
    return fail(writing ? "Could not save the budget." : "Could not load the event budget or report.",500);
  }
}
export function GET(request,context) { return handle(request,context); }
export function PUT(request,context) { return handle(request,context,true); }
