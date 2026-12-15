import { NextResponse, after } from "next/server";
import { dispatchQueuedNotifications } from "../../../../lib/notification-event-worker";

import {
  archiveEventRequest,
  cancelEventRequest,
  createEventComponent,
  createEventRequest,
  createEventTypeOption,
  deleteEventComponent,
  eventWorkflowTransition,
  eventsDataError,
  hasEventComponentsAdminAccess,
  hasEventRequestsAdminAccess,
  saveGovernorateRates,
  setEventComponentStatus,
  transitionEventRequest,
  updateEventComponent,
  updateEventRequest,
  uploadEventComponentAsset,
} from "../../../../lib/events-data";
import { verifyEventsAuthorizationToken } from "../../../../lib/events-action-auth";
import { directPageMutationAccess, verifySharedAdminPasswordDirect } from "../../../../lib/order-action-auth";
import { getDirectAccountGate } from "../../../../lib/products-auth";
import { featureGate } from "../../../../lib/feature-permissions-server";
import { assertEventRequestScope } from "../../../../lib/event-request-scope";
import { eventRequestScopeFor } from "../../../../lib/event-request-scope.mjs";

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
  return ["create-component", "update-component", "set-component-status", "delete-component", "upload-photo", "upload-file"].includes(action)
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
  "create-type": "events.requests.create_type",
  "save-governorate-rates": "events.requests.governorate_rates",
  "create-component": "events.components.create",
  "update-component": "events.components.edit",
  "set-component-status": "events.components.edit",
  "delete-component": "events.components.delete",
  "upload-photo": "events.components.upload",
  "upload-file": "events.components.upload",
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
  const required = ACTION_PERMISSION[action];
  if (required) {
    const permission = featureGate(gate, required);
    if (!permission.ok) return json({ ok: false, error: permission.error }, { status: permission.status || 403 });
  }

  const mutationAccess = directPageMutationAccess(gate.account || {}, [page]);
  if (mutationAccess !== true) {
    return json({ ok: false, error: `${page} Edit or Admin access is required.` }, { status: mutationAccess === null ? 503 : 403 });
  }

  try {
    if (action === "create-event") {
      // Default and legacy callers retain the existing pending-request flow.
      const creationStatus = body?.creationStatus ?? "pending";
      if (!["pending", "confirmed"].includes(creationStatus)) {
        return json({ ok: false, error: "Choose a valid event creation type." }, { status: 400 });
      }
      if (creationStatus === "confirmed") {
        // Do not let the new shortcut bypass the existing Workflow grant,
        // all-events scope or shared Admin password needed for confirmation.
        const workflow = featureGate(gate, "events.requests.workflow");
        if (!workflow.ok || ["own", "team", "none"].includes(eventRequestScopeFor(gate.account, "events.requests.workflow"))) {
          return json({ ok: false, error: "Event confirmation permission is required." }, { status: 403 });
        }
        const password = text(body?.confirmationPassword);
        if (!password) return json({ ok: false, error: "Admin password is required." }, { status: 400 });
        const verified = await verifySharedAdminPasswordDirect(password);
        if (verified === null) return json({ ok: false, error: "The direct Admin password context is unavailable." }, { status: 503 });
        // 403 (not 401): a wrong Admin password is not an expired login session.
        if (!verified) return json({ ok: false, error: "Invalid Admin password." }, { status: 403 });
      }
      const event = await createEventRequest(body?.payload || body, gate.account || {}, creationStatus === "confirmed" ? "in_progress" : "submitted", { basicOnly: body?.basicOnly === true });
      if (creationStatus === "confirmed") dispatchEventAlerts();
      return json({ ok: true, event, source: "supabase-next" }, { status: 201 });
    }

    if (action === "update-event") {
      const eventId = uuid(body?.eventId || body?.id);
      if (!eventId) return json({ ok: false, error: "Invalid event ID." }, { status: 400 });
      await assertEventRequestScope(gate.account, "events.requests.edit", eventId);
      if (!hasEventRequestsAdminAccess(gate.account || {})) {
        requireToken(body, gate.account, "events-request-action", { eventId, action: "edit" });
      }
      const event = await updateEventRequest(eventId, body?.payload || body, gate.account || {});
      dispatchEventAlerts();
      return json({ ok: true, event, source: "supabase-next" });
    }

    if (action === "workflow-transition") {
      const eventId = uuid(body?.eventId || body?.id);
      const transition = eventWorkflowTransition(body?.targetStatus || body?.target_status);
      if (!eventId || !transition) return json({ ok: false, error: "Invalid event request workflow action." }, { status: 400 });
      await assertEventRequestScope(gate.account, "events.requests.workflow", eventId);
      requireToken(body, gate.account, "events-request-workflow", { eventId, targetStatus: transition.to });
      const result = await transitionEventRequest(eventId, transition.to);
      dispatchEventAlerts();
      return json({ ok: true, ...result, source: "supabase-next" });
    }

    if (action === "request-action") {
      const eventId = uuid(body?.eventId || body?.id);
      const requestAction = text(body?.requestAction || body?.eventAction || body?.requestedAction).toLowerCase();
      if (!eventId || requestAction !== "cancel") return json({ ok: false, error: "Invalid event request action." }, { status: 400 });
      await assertEventRequestScope(gate.account, "events.requests.cancel", eventId);
      requireToken(body, gate.account, "events-request-action", { eventId, action: "cancel" });
      const event = await cancelEventRequest(eventId);
      dispatchEventAlerts();
      return json({ ok: true, action: "cancel", event, source: "supabase-next" });
    }

    if (action === "archive-event") {
      if (!hasEventRequestsAdminAccess(gate.account || {})) {
        return json({ ok: false, error: "Event Requests Admin access is required to archive event requests." }, { status: 403 });
      }
      await assertEventRequestScope(gate.account, "events.requests.archive", body?.eventId || body?.id);
      const event = await archiveEventRequest(body?.eventId || body?.id);
      return json({ ok: true, event, source: "supabase-next" });
    }

    if (action === "create-type") {
      const type = await createEventTypeOption(body?.label || body?.name);
      return json({ ok: true, type, source: "supabase-next" }, { status: 201 });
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
