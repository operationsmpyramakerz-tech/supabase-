import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../../lib/products-auth";
import { directPageMutationAccess } from "../../../../../lib/order-action-auth";
import { featureGate } from "../../../../../lib/feature-permissions-server";
import { getEvent } from "../../../../../lib/events-data";
import { rpc, select } from "../../../../../lib/supabase-rest";
import { validStaffingDay } from "../../../../../lib/event-staffing.mjs";

export const dynamic = "force-dynamic";
const PAGES = ["Event Calendar"];
const errorStatus = { "22023": 400, "23514": 409, "23P01": 409, P0002: 404 };
const json = (body, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const error = (message, status) => json({ ok: false, error: message }, status);

async function handle(request, params, write = false) {
  const gate = await getDirectAccountGate(PAGES);
  if (!gate.ok) return error(gate.error || "Authentication required.", gate.status || 503);
  for (const permission of ["events.calendar.view", "events.team.view", ...(write ? ["events.team.attendance_manage"] : [])]) {
    const result = featureGate(gate, permission);
    if (!result.ok) return error(result.error || "Staffing access is not allowed.", result.status || 403);
  }
  const canManage = directPageMutationAccess(gate.account, PAGES) === true && featureGate(gate, "events.team.attendance_manage").ok;
  if (write && !canManage) return error("Event Calendar edit access is required.", 403);
  const id = (await params)?.id;
  const body = write ? await request.json().catch(() => null) : null;
  const day = write ? body?.day : new URL(request.url).searchParams.get("day");
  if (!validStaffingDay(day)) return error("Choose a valid event date.", 400);
  try {
    const event = await getEvent(id);
    if (!event) return error("Event not found.", 404);
    const from = String(event.eventStartDate || "").slice(0, 10);
    const to = String(event.eventEndDate || event.eventStartDate || "").slice(0, 10);
    if (!from || day < from || day > to) return error("Pick a date within the event.", 400);
    const editable = canManage && !event.isArchived && event.status !== "cancelled";
    if (write) {
      if (!editable) return error("This event is read-only.", 409);
      if (!["need", "assign", "response", "attendance"].includes(body?.action)) return error("Invalid staffing action.", 400);
      const actor = String(gate.memberId || gate.account.userSupabaseId || gate.account.teamMemberId || gate.account.id || "").slice(0, 120);
      if (!actor) return error("Your account is missing an identifier.", 403);
      await rpc("erp_event_staffing_write_v1", { p_event: event.id, p_date: day, p_action: body.action, p_payload: body.payload || {}, p_actor: actor }, { attempts: 1 });
      return json({ ok: true });
    }
    const scope = { event_id: `eq.${event.id}`, duty_date: `eq.${day}` };
    const [needs, assignments, members] = await Promise.all([
      select("erp_event_staffing_needs", { ...scope, select: "role,needed" }),
      select("erp_event_staffing_assignments", { ...scope, select: "id,member_id,member_name,role,station,starts_at,ends_at,response,attendance", order: "starts_at.asc,member_name.asc,id.asc", limit: "1000" }),
      editable && new URL(request.url).searchParams.get("directory") === "1"
        ? select(String(process.env.SUPABASE_EVENT_TEAM_TABLE || "event_team_members").trim(), { select: "id,name,role,governorate,station", is_active: "eq.true", order: "name.asc", limit: "5000" })
        : [],
    ]);
    return json({ ok: true, editable, needs, assignments, members });
  } catch (err) {
    const code = err?.details?.code || err?.code;
    if (Object.hasOwn(errorStatus, code)) return error(err.message, errorStatus[code]);
    if (["42P01","42883","PGRST202","PGRST205"].includes(code)) return error("Staffing setup is required. Run the Staffing SQL update first.", 503);
    return error("Staffing could not be loaded or saved. Try again.", 502);
  }
}

export async function GET(request, { params }) { return handle(request, params); }
export async function POST(request, { params }) { return handle(request, params, true); }
