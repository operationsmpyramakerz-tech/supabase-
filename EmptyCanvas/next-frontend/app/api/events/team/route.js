import { NextResponse } from "next/server";

import {
  createEventTeamAttendance,
  createEventTeamMember,
  deleteEventTeamAttendance,
  deleteEventTeamMember,
  eventTeamDataError,
  listEventTeamAttendance,
  listEventTeamMembers,
  readEventTeamMemberIdPhoto,
  readEventTeamMemberProfilePhoto,
  updateEventTeamAttendance,
  updateEventTeamMember,
  uploadEventTeamIdPhoto,
} from "../../../../lib/event-team-data";
import { createEventTeamMemberWithAccount } from "../../../../lib/event-team-public-auth";
import { teamMemberDirectoryView } from "../../../../lib/event-team-directory.mjs";
import { listEvents } from "../../../../lib/events-data";
import { directPageMutationAccess } from "../../../../lib/order-action-auth";
import { getDirectAccountGate } from "../../../../lib/products-auth";
import { featureGate } from "../../../../lib/feature-permissions-server";
import { eventCalendarList } from "../../../../lib/events-read-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

const EVENT_ACCESS_PAGES = ["Event Requests", "Event Calendar", "Event Components"];
const ACTION_PERMISSION = Object.freeze({
  "create-member": "events.team.member_create",
  "create-member-account": "events.team.member_create",
  "update-member": "events.team.member_edit",
  "delete-member": "events.team.member_delete",
  "create-attendance": "events.team.attendance_manage",
  "update-attendance": "events.team.attendance_manage",
  "delete-attendance": "events.team.attendance_manage",
  "upload-id": "events.team.photo_upload",
});

function json(payload, init = {}) {
  return NextResponse.json(payload, {
    ...init,
    headers: { "Cache-Control": "private, no-store", ...(init.headers || {}) },
  });
}

function text(value) {
  return String(value ?? "").trim();
}

export async function GET(request) {
  const gate = await getDirectAccountGate(EVENT_ACCESS_PAGES);
  if (!gate.ok) return json({ ok: false, error: gate.error || "Authentication required." }, { status: gate.status || 503 });
  const viewGate = featureGate(gate, "events.team.view");
  if (!viewGate.ok) return json({ ok: false, error: viewGate.error }, { status: viewGate.status || 403 });

  const search = new URL(request.url).searchParams;
  const selectedIdPhoto = search.get("idPhotoFor");
  if (selectedIdPhoto !== null) {
    const permitted = directPageMutationAccess(gate.account || {}, EVENT_ACCESS_PAGES) === true
      && featureGate(gate, "events.team.member_edit").ok;
    if (!permitted) return json({ ok: false, error: "Identity photo access is required." }, { status: 403 });
    const url = await readEventTeamMemberIdPhoto(selectedIdPhoto).catch(() => "");
    if (!url) return json({ ok: false, error: "No ID photo is available." }, { status: 404 });
    return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
  }
  const selectedPhoto = search.get("profilePhotoFor");
  if (selectedPhoto !== null) {
    // Request only this member's registered photo after the same directory view gate.
    // Old installs without the photo column and missing or expired objects use initials.
    const photoUrl = await readEventTeamMemberProfilePhoto(selectedPhoto).catch(() => "");
    return json({ ok: true, photoUrl });
  }
  try {
    const canManagePrivate = directPageMutationAccess(gate.account || {}, EVENT_ACCESS_PAGES) === true
      && featureGate(gate, "events.team.member_edit").ok;
    const [members, attendance, events] = await Promise.all([
      listEventTeamMembers({ canManagePrivate }),
      listEventTeamAttendance(),
      listEvents({ includeArchived: true }),
    ]);
    return json({ ok: true, members, attendance, events: eventCalendarList(events), source: "supabase-next" });
  } catch (error) {
    console.error("[events-team] list failed:", error?.details || error?.message || error);
    return json({ ok: false, members: [], attendance: [], events: [], error: eventTeamDataError(error) }, { status: Number(error?.status) || 502 });
  }
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const action = text(body?.action).toLowerCase();
  const gate = await getDirectAccountGate(EVENT_ACCESS_PAGES);
  if (!gate.ok) return json({ ok: false, error: gate.error || "Authentication required." }, { status: gate.status || 503 });
  const viewGate = featureGate(gate, "events.team.view");
  if (!viewGate.ok) return json({ ok: false, error: viewGate.error }, { status: viewGate.status || 403 });

  const required = ACTION_PERMISSION[action];
  if (required) {
    const permission = featureGate(gate, required);
    if (!permission.ok) return json({ ok: false, error: permission.error }, { status: permission.status || 403 });
  }
  const mutationAccess = directPageMutationAccess(gate.account || {}, EVENT_ACCESS_PAGES);
  if (mutationAccess !== true) {
    return json({ ok: false, error: "Events Edit or Admin access is required." }, { status: mutationAccess === null ? 503 : 403 });
  }

  try {
    if (action === "create-member-account" || action === "update-member") {
      const payload = body?.payload || body;
      if ((payload.idPhotoDataUrl != null && payload.idPhotoDataUrl !== "") ||
          (action === "create-member-account" && payload.profilePhotoDataUrl != null && payload.profilePhotoDataUrl !== "")) {
        const photoGate = featureGate(gate, "events.team.photo_upload");
        if (!photoGate.ok) return json({ ok: false, error: photoGate.error }, { status: photoGate.status || 403 });
      }
      if (action === "create-member-account") {
        const member = await createEventTeamMemberWithAccount(payload, gate.account || {});
        return json({ ok: true, member: teamMemberDirectoryView(member, featureGate(gate, "events.team.member_edit").ok), source: "supabase-next" }, { status: 201 });
      }
    }
    if (action === "create-member") {
      const profilePhotoDataUrl = (body?.payload || body)?.profilePhotoDataUrl;
      if (profilePhotoDataUrl != null && profilePhotoDataUrl !== "") {
        const photoGate = featureGate(gate, "events.team.photo_upload");
        if (!photoGate.ok) return json({ ok: false, error: photoGate.error }, { status: photoGate.status || 403 });
      }
      const member = await createEventTeamMember({ ...(body?.payload || body), isActive: true }, gate.account || {}, null, { profilePhotoDataUrl });
      return json({ ok: true, member: teamMemberDirectoryView(member, featureGate(gate, "events.team.member_edit").ok), source: "supabase-next" }, { status: 201 });
    }
    if (action === "update-member") {
      const member = await updateEventTeamMember(body?.id || body?.memberId, body?.payload || body, gate.account || {});
      return json({ ok: true, member, source: "supabase-next" });
    }
    if (action === "delete-member") {
      const member = await deleteEventTeamMember(body?.id || body?.memberId);
      return json({ ok: true, member, source: "supabase-next" });
    }
    if (action === "create-attendance") {
      const attendance = await createEventTeamAttendance(body?.payload || body, gate.account || {});
      return json({ ok: true, attendance, source: "supabase-next" }, { status: 201 });
    }
    if (action === "update-attendance") {
      const attendance = await updateEventTeamAttendance(body?.id || body?.attendanceId, body?.payload || body, gate.account || {});
      return json({ ok: true, attendance, source: "supabase-next" });
    }
    if (action === "delete-attendance") {
      const attendance = await deleteEventTeamAttendance(body?.id || body?.attendanceId);
      return json({ ok: true, attendance, source: "supabase-next" });
    }
    if (action === "upload-id") {
      const uploaded = await uploadEventTeamIdPhoto({ dataUrl: body?.dataUrl, fileName: body?.fileName });
      return json({ ok: true, url: uploaded.url, source: "supabase-next" }, { status: 201 });
    }
    return json({ ok: false, error: "Unsupported Event Team action." }, { status: 400 });
  } catch (error) {
    if (action === "create-member-account") {
      const status = Number(error?.status) || 500;
      // Database errors can contain personal information; don't return or log it.
      if (status >= 500) console.error("[events-team] member account creation failed:", status);
      const validationCodes = ["INVALID_ID", "NAME_REQUIRED", "INVALID_EMAIL", "INVALID_PAYMENT", "PHOTO_URL_NOT_ALLOWED",
        "PASSWORD_MISMATCH", "PASSWORD_LENGTH", "PHOTO_TOO_LARGE", "ALREADY_REGISTERED", "EMAIL_UNAVAILABLE"];
      const safeMessage = validationCodes.includes(error?.code) ? error.message :
        status === 400 || status === 413 ? "Choose a valid PNG, JPG, or WebP photo within the size limit." :
        "Could not create the member account. Check the Event Team setup and try again.";
      return json({ ok: false, error: safeMessage }, { status });
    }
    console.error(`[events-team] mutation ${action || "unknown"} failed:`, error?.details || error?.message || error);
    return json({ ok: false, error: eventTeamDataError(error) }, { status: Number(error?.status) || 500 });
  }
}
