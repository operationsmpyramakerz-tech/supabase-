import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../../lib/products-auth";
import { directPageMutationAccess, verifySharedAdminPasswordDirect } from "../../../../../lib/order-action-auth";
import { featureGate } from "../../../../../lib/feature-permissions-server";
import { getEvent, hasEventRequestsAdminAccess, listEventComponents } from "../../../../../lib/events-data";
import { rpc, select } from "../../../../../lib/supabase-rest";
import { assertEventRequestScope } from "../../../../../lib/event-request-scope";
import { readStationPlan } from "../../../../../lib/event-station-planning.mjs";
import { coverageForDay } from "../../../../../lib/event-staffing-shifts.mjs";
import { STAFFING_ROLES, validStaffingDay } from "../../../../../lib/event-staffing.mjs";
import { inviteUrl, renderStaffingInviteEmail, validInviteId } from "../../../../../lib/event-staffing-invite.mjs";
import { sendStaffingInviteMessage } from "../../../../../lib/users-center-email";


export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const PAGES = ["Event Calendar"];
const errorStatus = { "22023": 400, "23514": 409, "23P01": 409, P0002: 404, "22P02": 400 };
const json = (body, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const error = (message, status) => json({ ok: false, error: message }, status);
const missingSchema = err => ["42P01","42703","42883","PGRST202","PGRST204","PGRST205"].includes(err?.details?.code || err?.code);
const inviteActions = ["invite-review", "invite-send"];
const shiftActions = ["shift-target", "shift-replace"];
const planActions = ["station-plan", "general-team-plan", "station-add"];
const agendaActions = ["agenda-save", "agenda-delete"];
const portalActions = { "portal-unpublish": "unpublish", "portal-accept": "accept", "portal-decline": "decline" };
const publicationActions = ["portal-preview", "portal-publish"];
const dailyPlanAction = "daily-plan";

async function readDailyPlan(eventId, day) {
  const scope={event_id:`eq.${eventId}`,duty_date:`eq.${day}`};
  let costReady=true;
  const [needs, roles] = await Promise.all([
    select("erp_event_staffing_needs", {...scope,select:"role,needed,unit_cost"}).catch(async err=>{
      if (!["42703","PGRST204"].includes(err?.details?.code || err?.code)) throw err;
      costReady=false;
      return (await select("erp_event_staffing_needs",{...scope,select:"role,needed"})).map(row=>({...row,unit_cost:null}));
    }),
    select("erp_event_staffing_daily_roles", { event_id: `eq.${eventId}`, select: "id,label", order: "label.asc,id.asc", limit: "50" })
      .catch(err => { if (missingSchema(err)) return null; throw err; }),
  ]);
  return { needs, dailyRoles: roles || [], dailyRolesReady: roles !== null, costReady };
}

async function readPortal(eventId, day, editable) {
  if (!editable) return null;
  try { return await rpc("erp_event_team_portal_admin_read_v1", { p_event: eventId, p_day: day }, { attempts: 1 }); }
  catch (err) { if (missingSchema(err)) return null; throw err; }
}

async function readShifts(eventId, day) {
  try {
    const result = await rpc("erp_event_staffing_shifts_read_v1", { p_event: eventId, p_date: day }, { attempts: 1 });
    return { ready: true, targets: result?.targets || [], replacements: result?.replacements || [] };
  } catch (err) {
    // Do not disable Phase 2/3 staffing if the new migration is not applied yet.
    if (missingSchema(err)) return { ready: false, targets: [], replacements: [] };
    throw err;
  }
}

async function readDayCoverage(eventId, day) {
  const shifts = await readShifts(eventId, day);
  if (!shifts.ready || !shifts.targets.length) return { ready: shifts.ready, slots: [] };
  const assignments = [];
  // Use stable pagination and only confirmed responses; never return member data here.
  const limit = 500;
  for (let offset = 0; ; offset += limit) {
    const rows = await select("erp_event_staffing_assignments", {
      event_id: `eq.${eventId}`, duty_date: `eq.${day}`, response: "eq.confirmed",
      select: "member_id,role,station,starts_at,ends_at,response", order: "id.asc", limit, offset,
    });
    assignments.push(...rows);
    if (rows.length < limit) break;
  }
  return { ready: true, slots: coverageForDay(shifts.targets, assignments, STAFFING_ROLES.map(role => role.id)) };
}

async function handleInvite(event, day, action, payload, actor) {
  if (!validInviteId(payload?.assignmentId)) return error("Invalid assignment.", 400);
  const args = { p_event: event.id, p_date: day, p_assignment: payload.assignmentId, p_actor: actor };
  const manage = (p_action, p_email = null, p_hash = null) => rpc("erp_event_staffing_invite_manage_v1",
    { ...args, p_action, p_email, p_hash }, { attempts: 1 });
  if (action === "invite-review") {
    const row = await manage("review");
    return json({ ok: true, review: { email: row.email, name: row.name, event: row.event, station: row.station,
      day: row.day, start: row.start, end: row.end, role: row.role } });
  }
  const email = payload?.expectedEmail;
  if (typeof email !== "string" || !email || email.length > 220) return error("Review the recipient before sending.", 400);
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  let url;
  try {
    const origin = process.env.ERP_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || "https://operation.propyramakerz.com";
    url = inviteUrl(origin.trim(), token);
  } catch { return error("The public ERP address must use HTTPS.", 503); }
  const row = await manage("issue", email, hash);
  try {
    await sendStaffingInviteMessage(renderStaffingInviteEmail(row, url));
  } catch (err) {
    await manage("unconfirmed", null, hash).catch(() => {});
    if (err?.code === "ERP_MAIL_NOT_CONFIGURED") return error(err.message, 503);
    return error("Email delivery could not be confirmed. Wait one minute before resending.", 502);
  }
  // Mail acceptance is already known. Do not prompt a duplicate if a status-only write fails.
  const recorded = await manage("sent", null, hash).catch(() => null);
  return json({ ok: true, deliveryRecorded: recorded?.recorded === true });
}

async function inviteSummaries(assignments) {
  if (!assignments.length) return [];
  const ids = assignments.map(row => row.id).filter(validInviteId);
  const batches = [];
  for (let index = 0; index < ids.length; index += 100) batches.push(ids.slice(index, index + 100));
  try {
    return (await Promise.all(batches.map(batch => select("erp_event_staffing_invites", {
      select: "assignment_id,delivery,issued_at,expires_at", assignment_id: `in.(${batch.join(",")})`, limit: 100,
    })))).flat();
  } catch (err) {
    // Keep Phase 2 usable if the invite migration is temporarily missing.
    if (missingSchema(err)) return [];
    throw err;
  }
}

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
  const search = write ? null : new URL(request.url).searchParams;
  const wholeEvent = search?.get("coverage") === "event";
  const agenda = search?.get("agenda") === "1";
  const stationMembers = search?.get("stationMembers") === "1";
  const stationMembersWrite = body?.action === "station-members-save";
  const day = write ? body?.day : search.get("day");
  if (!wholeEvent && !validStaffingDay(day)) return error("Choose a valid event date.", 400);
  try {
    const event = await getEvent(id);
    if (!event) return error("Event not found.", 404);
    if (wholeEvent) {
      const requests = await getDirectAccountGate(["Event Requests"]);
      if (!requests.ok) return error(requests.error || "Event Requests access is required.", requests.status || 403);
      const access = featureGate(requests, "events.requests.view");
      if (!access.ok) return error(access.error || "Event Requests access is required.", access.status || 403);
      await assertEventRequestScope(requests.account, "events.requests.view", event);
      const coverage = await rpc("erp_event_staffing_readiness_v1", { p_event: event.id }, { attempts: 1 });
      return coverage ? json({ ...coverage, ok: true, ready: true }) : error("Event not found.", 404);
    }
    const from = String(event.eventStartDate || "").slice(0, 10);
    const to = String(event.eventEndDate || event.eventStartDate || "").slice(0, 10);
    if (!from || day < from || day > to) return error("Pick a date within the event.", 400);
    const editable = canManage && !event.isArchived && event.status !== "cancelled";
    if (agenda || agendaActions.includes(body?.action) || stationMembers || stationMembersWrite) {
      const requests = await getDirectAccountGate(["Event Requests"]);
      if (!requests.ok) return error(requests.error || "Event Requests access is required.", requests.status || 403);
      const view = featureGate(requests, "events.requests.view");
      if (!view.ok) return error(view.error || "Event Requests access is required.", view.status || 403);
      await assertEventRequestScope(requests.account, "events.requests.view", event);
      if (stationMembers) {
        const result=await rpc("erp_event_station_members_read_v1",{p_event:event.id,p_day:day},{attempts:1});
        return json({ok:true,editable:editable && ["submitted","in_progress"].includes(event.status) && featureGate(requests,"events.requests.edit").ok && directPageMutationAccess(requests.account,["Event Requests"])===true,...result});
      }
      if (agenda) {
        const result = await rpc("erp_event_agenda_read_v1", {p_event:event.id,p_day:day}, {attempts:1});
        return json({ ok:true,...result });
      }
      if (!editable) return error("This event is read-only.",409);
      const edit = featureGate(requests, "events.requests.edit");
      if (!edit.ok || directPageMutationAccess(requests.account, ["Event Requests"]) !== true)
        return error("Event Requests edit access is required to edit this event plan.",403);
      await assertEventRequestScope(requests.account, "events.requests.edit", event);
      if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "") || request.headers.get("sec-fetch-site") === "cross-site")
        return error("Invalid agenda request.",400);
      const actor = String(gate.memberId || gate.account.userSupabaseId || gate.account.teamMemberId || gate.account.id || "").slice(0,120);
      if (!actor) return error("Your account is missing an identifier.",403);
      if (stationMembersWrite) {
        const {componentId,memberIds,expectedMemberIds}=body.payload || {};
        const validList=list=>Array.isArray(list) && list.length<=500 && list.every(validInviteId) && new Set(list).size===list.length;
        if (!validInviteId(componentId) || !validList(memberIds) || !validList(expectedMemberIds))
          return error("Invalid station member selection.",400);
        const result=await rpc("erp_event_station_members_write_v1",{
          p_event:event.id,p_day:day,p_component:componentId,p_members:memberIds,p_expected:expectedMemberIds,p_actor:actor,
        },{attempts:1});
        return json({ok:true,editable,...result});
      }
      if (body.payload && Object.hasOwn(body.payload,"stations")) return error("Agenda accepts only a title and time range.",400);
      await rpc("erp_event_agenda_write_v2", {p_event:event.id,p_day:day,
        p_action:body.action === "agenda-save" ? "save" : "delete",p_body:body.payload || {},p_actor:actor}, {attempts:1});
      return json({ok:true});
    }
    if (write) {
      if (!editable) return error("This event is read-only.", 409);
      if (![...inviteActions, ...shiftActions, ...planActions, ...publicationActions, ...Object.keys(portalActions), dailyPlanAction, "need", "assign", "response", "attendance"].includes(body?.action)) return error("Invalid staffing action.", 400);
      const actor = String(gate.memberId || gate.account.userSupabaseId || gate.account.teamMemberId || gate.account.id || "").slice(0, 120);
      if (!actor) return error("Your account is missing an identifier.", 403);
      if ([...inviteActions, ...shiftActions, ...planActions, ...publicationActions, ...Object.keys(portalActions), dailyPlanAction].includes(body.action)
        && (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "") || request.headers.get("sec-fetch-site") === "cross-site"))
        return error("Invalid staffing request.", 400);
      if (body.action === dailyPlanAction) {
        const { role, label, needed, expected, unitCost, expectedCost } = body.payload || {};
        const validCost = v => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000000 && Math.abs(v * 100 - Math.round(v * 100)) < 0.00001;
        if ((needed > 0 && !validCost(unitCost)) || (expectedCost !== null && !validCost(expectedCost)))
          return error("Enter a valid cost per person (EGP).", 400);
        if (!Number.isInteger(needed) || needed < 0 || needed > 100 ||
          (expected !== null && (!Number.isInteger(expected) || expected < 0 || expected > 100)) ||
          !(typeof role === "string" && role.length <= 42 && label === null ||
            role === null && typeof label === "string" && label.length <= 48)) {
          return error("Pick a role and enter a whole number from 0 to 100.", 400);
        }
        await rpc("erp_event_staffing_daily_plan_v2", {
          p_event: event.id, p_day: day, p_role: role, p_label: label,
          p_needed: needed, p_expected: expected, p_actor: actor,
          p_unit_cost: needed > 0 ? unitCost : null, p_expected_cost: expectedCost,
        }, { attempts: 1 });
        return json({ ok: true, ...await readDailyPlan(event.id, day) });
      }
      if (planActions.includes(body.action)) {
        const general = body.action === "general-team-plan";
        const unscheduled = body.action === "station-add";
        const { quantity, workingCost } = body.payload || {};
        if (unscheduled && (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000 ||
          !Number.isFinite(workingCost) || workingCost < 0 || workingCost > 100000000))
          return error("Enter a valid project quantity and working cost.", 400);
        const plan = unscheduled ? { quantity, workingCost: Math.round(workingCost * 100) / 100 }
          : readStationPlan({ ...body.payload, day }, { general });
        let project = null;
        if (!general) {
          const requests = await getDirectAccountGate(["Event Requests"]);
          if (!requests.ok) return error(requests.error || "Event Requests access is required.", requests.status || 403);
          for (const key of ["events.requests.view", "events.requests.edit"]) {
            if (!featureGate(requests, key).ok) return error("Event Requests edit access is required to add a station.", 403);
          }
          if (directPageMutationAccess(requests.account, ["Event Requests"]) !== true) return error("Event Requests edit access is required to add a station.", 403);
          await assertEventRequestScope(requests.account, "events.requests.view", event);
          await assertEventRequestScope(requests.account, "events.requests.edit", event);
          if (!hasEventRequestsAdminAccess(requests.account)) {
            if (typeof body.authorizationPassword !== "string" || !body.authorizationPassword.trim()) return error("Enter the Admin password to add this station.", 403);
            const verified = await verifySharedAdminPasswordDirect(body.authorizationPassword.trim());
            if (verified === null) return error("Admin verification is temporarily unavailable.", 503);
            if (!verified) return error("Invalid Admin password.", 403);
          }
          const component = (await listEventComponents({ activeOnly: true, force: true })).find(row => row.id === body.payload?.componentId && row.isActive && row.category === "project");
          if (!component) return error("Choose an active Project Resource from Event Components.", 400);
          project = { plannedStation: true, componentId: component.id, title: component.name, description: "", notes: "", quantity: plan.quantity, workingCost: plan.workingCost };
        }
        if (unscheduled) {
          const saved = await rpc("erp_event_add_unscheduled_station_v1", {p_event:event.id,p_project:project,p_actor:actor}, {attempts:1});
          return json({ok:true,projectAdded:saved?.projectAdded === true});
        }
        const saved = await rpc("erp_event_station_plan_v1", {
          p_event: event.id, p_day: day, p_start: plan.start, p_end: plan.end, p_project: project, p_needs: plan.needs, p_actor: actor,
        }, { attempts: 1 });
        return json({ ok: true, projectAdded: saved?.projectAdded === true });
      }
      if (body.action === "portal-preview") {
        const preview = await rpc("erp_event_team_publish_preview_v1", { p_event: event.id, p_day: day }, { attempts: 1 });
        return preview ? json({ ok: true, preview }) : error("This event day is closed.", 409);
      }
      if (body.action === "portal-publish") {
        const revision = body.payload?.revision;
        if (typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision)) return error("Review the openings before publishing.", 400);
        const result = await rpc("erp_event_team_publish_reviewed_v1", {
          p_event: event.id, p_day: day, p_revision: revision, p_actor: actor,
        }, { attempts: 1 });
        if (result?.saved !== true) return error("Could not confirm publication. Refresh before trying again.", 502);
        return json({ ok: true, alreadyPublished: result.alreadyPublished === true });
      }
      if (Object.hasOwn(portalActions, body.action)) {
        await rpc("erp_event_team_portal_write_v1", {
          p_event: event.id, p_day: day, p_action: portalActions[body.action], p_body: body.payload || {}, p_member: null, p_actor: actor,
        }, { attempts: 1 });
        return json({ ok: true });
      }
      if (inviteActions.includes(body.action)) return await handleInvite(event, day, body.action, body.payload, actor);
      await rpc(shiftActions.includes(body.action) ? "erp_event_staffing_shifts_write_v1" : "erp_event_staffing_write_v1", { p_event: event.id, p_date: day, p_action: body.action, p_payload: body.payload || {}, p_actor: actor }, { attempts: 1 });
      return json({ ok: true });
    }
    if (search.get("daily") === "1") return json({ok:true,editable,...await readDailyPlan(event.id,day)});
    if (search.get("coverage") === "1") {
      return json({ ok: true, editable, ...await readDayCoverage(event.id, day) });
    }
    const scope = { event_id: `eq.${event.id}`, duty_date: `eq.${day}` };
    const [plan, assignments, members, shifts, portal] = await Promise.all([
      readDailyPlan(event.id, day),
      select("erp_event_staffing_assignments", { ...scope, select: "id,member_id,member_name,role,station,starts_at,ends_at,response,attendance", order: "starts_at.asc,member_name.asc,id.asc", limit: "1000" }),
      editable && new URL(request.url).searchParams.get("directory") === "1"
        ? select(String(process.env.SUPABASE_EVENT_TEAM_TABLE || "event_team_members").trim(), { select: "id,name,governorate,station", is_active: "eq.true", order: "name.asc", limit: "5000" })
        : [],
      readShifts(event.id, day),
      readPortal(event.id, day, editable),
    ]);
    const invitations = editable ? await inviteSummaries(assignments) : [];
    return json({ ok: true, editable, ...plan, assignments, members, invitations, shifts, portal });
  } catch (err) {
    const code = err?.details?.code || err?.code;
    if ((stationMembers || stationMembersWrite || agendaActions.includes(body?.action)) && missingSchema(err))
      return error("Apply the Event Station Members SQL update first.",503);
    if ((agenda || body?.action === "station-add") && missingSchema(err))
      return error("Apply the Event Agenda SQL update first.", 503);
    if ((agenda || agendaActions.includes(body?.action) || stationMembers || stationMembersWrite) && [403,404,503].includes(err?.status))
      return error(err.message,err.status);
    if (wholeEvent && missingSchema(err)) return error("Apply the Event Staffing Readiness SQL update first.", 503);
    if (wholeEvent && [403, 404, 503].includes(err?.status)) return error(err.message, err.status);
    if (planActions.includes(body?.action) && Number(err?.status) >= 400 && Number(err?.status) < 500 && !missingSchema(err) && !Object.hasOwn(errorStatus, code)) return error(err.message, err.status);
    if (Object.hasOwn(errorStatus, code)) return error(err.message, errorStatus[code]);
    if (missingSchema(err) && body?.action === dailyPlanAction) return error("Apply the Staffing Role Costs SQL update first.", 503);
    if (missingSchema(err) && planActions.includes(body?.action)) return error("Apply the Event Station Planning SQL update first.", 503);
    if (missingSchema(err) && publicationActions.includes(body?.action)) return error("Apply the Event Team Publication Review SQL update first.", 503);
    if (missingSchema(err)) return error(Object.hasOwn(portalActions, body?.action) ? "Run the Event Team Member Portal SQL update first." : inviteActions.includes(body?.action) ? "Run the Staffing Invitations SQL update first." : shiftActions.includes(body?.action) ? "Run the Shift Coverage SQL update first." : "Staffing setup is required. Run the Staffing SQL update first.", 503);
    return error("Staffing could not be loaded or saved. Try again.", 502);
  }
}

export async function GET(request, { params }) { return handle(request, params); }
export async function POST(request, { params }) { return handle(request, params, true); }
