import { NextResponse, after } from "next/server";
import { dispatchQueuedNotifications } from "../../../../lib/notification-event-worker";

import {
  archiveEventRequest,
  cancelEventRequest,
  createEventComponent,
  createEventRequest,
  createEventTypeOption,
  changeEventTypeOption,
  listEventTypes,
  deleteEventRequest,
  deleteEventComponent,
  eventWorkflowTransition,
  eventsDataError,
  hasEventComponentsAdminAccess,
  hasEventRequestsAdminAccess,
  saveGovernorateRates,
  setEventComponentStatus,
  transitionEventRequest,
  updateCalendarEventStatus,
  updateEventComponent,
  updateEventRequest,
  uploadEventComponentAsset,
} from "../../../../lib/events-data";
import { prepareEventComponentFileUpload, completeEventComponentFileUpload } from "../../../../lib/event-component-direct-upload";
import { verifyEventsAuthorizationToken } from "../../../../lib/events-action-auth";
import { directPageMutationAccess } from "../../../../lib/order-action-auth";
import { getDirectAccountGate } from "../../../../lib/products-auth";
import { featureGate } from "../../../../lib/feature-permissions-server";
import { assertEventRequestScope } from "../../../../lib/event-request-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

function json(payload, init = {}) {
  return NextResponse.json(payload, {
    ...init,
    headers: { "Cache-Control": "private, no-store", ...(init.headers || {}) },
  });
}

function text(value) {
  return String(value ?? "").trim();
}

function dispatchEventAlerts() {
  after(() => dispatchQueuedNotifications({ limit: 6 }).catch(error =>
    console.warn("[notifications] Event delivery deferred:", error?.message)));
}

function uuid(value) {
  const id = text(value);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ? id : "";
}

function actionPage(action = "") {
  return ["create-component", "update-component", "set-component-status", "delete-component", "upload-photo", "upload-file", "prepare-file-upload", "complete-file-upload"].includes(action)
    ? "Event Components"
    : "Event Requests";
}

function requireToken(body, account, scope, claims = {}) {
  return verifyEventsAuthorizationToken(body?.authorizationToken || body?.adminToken || "", account || {}, scope, claims);
}

const ACTION_PERMISSION = Object.freeze({
  "create-event": "events.requests.create",
  "update-event": "events.requests.edit",
  "workflow-transition": "events.requests.workflow",
  "request-action": "events.requests.cancel",
  "archive-event": "events.requests.archive",
  "delete-event": "events.requests.delete",
  "create-type": "events.requests.create_type",
  "edit-type": "events.requests.edit_type",
  "delete-type": "events.requests.delete_type",
  "save-governorate-rates": "events.requests.governorate_rates",
  "create-component": "events.components.create",
  "update-component": "events.components.edit",
  "set-component-status": "events.components.edit",
  "delete-component": "events.components.delete",
  "upload-photo": "events.components.upload",
  "upload-file": "events.components.upload",
  "prepare-file-upload": "events.components.upload",
  "complete-file-upload": "events.components.upload",
});

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const action = text(body?.action).toLowerCase();
  const page = actionPage(action);
  const gate = await getDirectAccountGate([page]);
  if (!gate.ok) return json({ ok: false, error: gate.error || "Authentication required." }, { status: gate.status || 503 });
  // Enforce the corresponding module's view grant before permitting writes.
  const guarded = featureGate(gate, page === "Event Components" ? "events.components.view" : "events.requests.view");
  if (!guarded.ok) return json({ ok: false, error: guarded.error }, { status: guarded.status || 403 });
  // Legacy create callers still submit a request unless they explicitly choose Confirmed.
  const creationStatus = action === "create-event" ? body?.creationStatus ?? "pending" : null;
  if (action === "create-event" && !["pending", "confirmed"].includes(creationStatus)) {
    return json({ ok: false, error: "Choose a valid event creation type." }, { status: 400 });
  }
  const createConfirmed = creationStatus === "confirmed";
  const required = createConfirmed ? "events.requests.create_confirmed" : ACTION_PERMISSION[action];
  const detailedEventAction = ["update-event", "archive-event", "delete-event"].includes(action);
  if (required) {
    const permission = detailedEventAction ? featureGate(gate, required, { legacyAllowed:false }) : featureGate(gate, required);
    if (!permission.ok) return json({ ok: false, error: permission.error }, { status: permission.status || 403 });
  }

  // Page membership and View are already checked above. An explicit Confirmed
  // creation grant allows this one write, not editing or confirming existing events.
  if (!createConfirmed) {
    const mutationAccess = directPageMutationAccess(gate.account || {}, [page]);
    if (mutationAccess !== true) {
      return json({ ok: false, error: `${page} Edit or Admin access is required.` }, { status: mutationAccess === null ? 503 : 403 });
    }
  }

  if ((detailedEventAction || ["create-type", "edit-type", "delete-type"].includes(action))
      && (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")
          || request.headers.get("sec-fetch-site") === "cross-site")) {
    return json({ ok:false, error:"Invalid event action request." }, { status:400 });
  }

  try {
    if (action === "create-event") {
      const event = await createEventRequest(body?.payload || body, gate.account || {}, creationStatus === "confirmed" ? "in_progress" : "submitted", { basicOnly: body?.basicOnly === true });
      if (creationStatus === "confirmed") dispatchEventAlerts();
      return json({ ok: true, event, source: "supabase-next" }, { status: 201 });
    }

    if (action === "update-event") {
      const eventId = uuid(body?.eventId || body?.id);
      if (!eventId) return json({ ok: false, error: "Invalid event ID." }, { status: 400 });
      await assertEventRequestScope(gate.account, "events.requests.edit", eventId);
      const event = await updateEventRequest(eventId, body?.payload || body, gate.account || {});
      dispatchEventAlerts();
      return json({ ok: true, event, source: "supabase-next" });
    }

    if (action === "calendar-status") {
      const eventId = uuid(body?.eventId);
      const targetStatus = body?.targetStatus;
      if (!eventId || !["in_progress", "completed", "cancelled"].includes(targetStatus)
          || !["submitted", "in_progress", "completed", "cancelled"].includes(body?.expectedStatus))
        return json({ ok: false, error: "Invalid event status change." }, { status: 400 });
      if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")
          || request.headers.get("sec-fetch-site") === "cross-site")
        return json({ ok: false, error: "Invalid event status request." }, { status: 400 });
      const calendarGate = featureGate(await getDirectAccountGate(["Event Calendar"]), "events.calendar.view");
      if (!calendarGate?.ok)
        return json({ ok: false, error: "Event Calendar access is required." }, { status: calendarGate?.status || 403 });
      const key = targetStatus === "cancelled" ? "events.requests.cancel" : "events.requests.workflow";
      const permission = featureGate(gate, key, { legacyAllowed: hasEventRequestsAdminAccess(gate.account || {}) });
      if (!permission.ok) return json({ ok: false, error: permission.error }, { status: permission.status || 403 });
      await assertEventRequestScope(gate.account, key, eventId);
      const event = await updateCalendarEventStatus(eventId, targetStatus, body.expectedStatus, gate.account);
      dispatchEventAlerts();
      return json({ ok: true, event: { id: event.id, status: event.status, isArchived: event.isArchived } });
    }

    if (action === "workflow-transition") {
      const eventId = uuid(body?.eventId || body?.id);
      const transition = eventWorkflowTransition(body?.targetStatus || body?.target_status);
      if (!eventId || !transition) return json({ ok: false, error: "Invalid event request workflow action." }, { status: 400 });
      await assertEventRequestScope(gate.account, "events.requests.workflow", eventId);
      requireToken(body, gate.account, "events-request-workflow", { eventId, targetStatus: transition.to });
      const result = await transitionEventRequest(eventId, transition.to, gate.account);
      dispatchEventAlerts();
      return json({ ok: true, ...result, source: "supabase-next" });
    }

    if (action === "request-action") {
      const eventId = uuid(body?.eventId || body?.id);
      const requestAction = text(body?.requestAction || body?.eventAction || body?.requestedAction).toLowerCase();
      if (!eventId || requestAction !== "cancel") return json({ ok: false, error: "Invalid event request action." }, { status: 400 });
      await assertEventRequestScope(gate.account, "events.requests.cancel", eventId);
      requireToken(body, gate.account, "events-request-action", { eventId, action: "cancel" });
      const event = await cancelEventRequest(eventId, gate.account);
      dispatchEventAlerts();
      return json({ ok: true, action: "cancel", event, source: "supabase-next" });
    }

    if (action === "archive-event" || action === "delete-event") {
      const eventId = uuid(body?.eventId || body?.id);
      if (!eventId) return json({ ok:false, error:"Invalid event ID." }, { status:400 });
      await assertEventRequestScope(gate.account, ACTION_PERMISSION[action], eventId);
      const removing = action === "delete-event";
      const event = await (removing ? deleteEventRequest : archiveEventRequest)(eventId, gate.account);
      return json({ ok:true, event: removing ? { id:event.id } : event, source:"supabase-next" });
    }

    if (action === "create-type") {
      const type = await createEventTypeOption(body?.label || body?.name);
      return json({ ok: true, type, types: await listEventTypes({ force:true }), source: "supabase-next" }, { status: 201 });
    }
    if (action === "edit-type" || action === "delete-type") {
      const type = await changeEventTypeOption({
        code: text(body?.code), expectedLabel: text(body?.expectedLabel),
        label: body?.label, remove: action === "delete-type",
      });
      return json({ ok:true, type, types:await listEventTypes({ force:true }), source:"supabase-next" });
    }

    if (action === "save-governorate-rates") {
      if (!hasEventRequestsAdminAccess(gate.account || {})) {
        requireToken(body, gate.account, "events-governorate-rates");
      }
      const rates = await saveGovernorateRates(body?.payload || body, gate.account || {});
      return json({ ok: true, rates, source: "supabase-next" });
    }

    if (action === "create-component") {
      if (!hasEventComponentsAdminAccess(gate.account || {})) {
        requireToken(body, gate.account, "events-component-create");
      }
      const component = await createEventComponent(body?.payload || body);
      return json({ ok: true, component, source: "supabase-next" }, { status: 201 });
    }

    if (action === "update-component" || action === "set-component-status") {
      const componentId = uuid(body?.componentId || body?.id);
      if (!componentId) return json({ ok: false, error: "Invalid component ID." }, { status: 400 });
      if (!hasEventComponentsAdminAccess(gate.account || {})) {
        requireToken(body, gate.account, "events-component-edit", { componentId });
      }
      const component = action === "set-component-status"
        ? await setEventComponentStatus(componentId, body?.payload?.isActive)
        : await updateEventComponent(componentId, body?.payload || body);
      return json({ ok: true, component, source: "supabase-next" });
    }

    if (action === "delete-component") {
      if (!hasEventComponentsAdminAccess(gate.account || {})) {
        return json({ ok: false, error: "Event Components Admin access is required to manage event components." }, { status: 403 });
      }
      await deleteEventComponent(body?.componentId || body?.id);
      return json({ ok: true, source: "supabase-next" });
    }

    if (action === "prepare-file-upload" || action === "complete-file-upload") {
      if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")
          || request.headers.get("sec-fetch-site") === "cross-site")
        return json({ok:false,error:"Invalid event attachment upload request."},{status:400});
      const rawId = text(body?.componentId || body?.component_id);
      const componentId = uuid(rawId);
      if (rawId && !componentId) return json({ok:false,error:"Invalid component ID."},{status:400});
      const editPermission = featureGate(gate, componentId ? "events.components.edit" : "events.components.create");
      if (!editPermission.ok) return json({ok:false,error:editPermission.error},{status:editPermission.status || 403});
      if (action === "prepare-file-upload") {
        if (!hasEventComponentsAdminAccess(gate.account || {})) {
          if (componentId) requireToken(body, gate.account, "events-component-edit", {componentId});
          else requireToken(body, gate.account, "events-component-create");
        }
        const ticket = await prepareEventComponentFileUpload(gate.account,componentId,body);
        return json({ok:true,...ticket},{status:201});
      }
      // The signed, short-lived reference proves that this account was
      // authorized to begin the upload; the current permissions are rechecked.
      const result = await completeEventComponentFileUpload(gate.account,componentId,body?.uploadRef);
      return json({ok:true,...result},{status:201});
    }

    if (action === "upload-photo" || action === "upload-file") {
      const componentId = uuid(body?.componentId || body?.component_id);
      if (!hasEventComponentsAdminAccess(gate.account || {})) {
        if (componentId) requireToken(body, gate.account, "events-component-edit", { componentId });
        else requireToken(body, gate.account, "events-component-create");
      }
      const uploaded = await uploadEventComponentAsset({
        kind: action === "upload-photo" ? "photo" : "file",
        dataUrl: body?.dataUrl || body?.data_url,
        fileName: body?.fileName || body?.file_name,
      });
      return json({ ok: true, ...uploaded, source: "supabase-next" }, { status: 201 });
    }

    return json({ ok: false, error: "Unsupported Events mutation." }, { status: 400 });
  } catch (error) {
    console.error(`[events] direct mutation ${action || "unknown"} failed:`, error?.details || error?.message || error);
    const message = error?.code === "EVENTS_AUTHORIZATION_FAILED"
      ? (error?.message || "Events Admin authorization is required.")
      : eventsDataError(error);
    return json({ ok: false, error: message }, { status: Number(error?.status) || 500 });
  }
}
