import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { featureAllowed, FEATURE_DEFINITIONS, ACTIVE_PILOT_FEATURE_KEYS } from "../lib/feature-permissions-registry.js";
import { legacyFeaturePreview } from "../lib/users-center-legacy-permission-preview.mjs";
import { eventConfirmation } from "../lib/event-confirmation.mjs";
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const calendar = read("components/events/EventsCalendarClient.jsx");
const dock = read("components/events/EventsAddDock.jsx");
const css = read("public/css/events-add-dock-v1.css");
const form = read("components/events/EventRequestFormClient.jsx");
const page = read("app/events/new/page.jsx");
const route = read("app/api/events/mutations-direct/route.js");
const data = read("lib/events-data.js");

test("the Calendar Add button opens a modal directly, with the selected day and no status menu", () => {
  assert.match(calendar, /<EventsAddDock onCreate=\{openNewEvent\} singleActionLabel="Add Event"/);
  assert.match(calendar, /if \(!canCreatePending && !canCreateConfirmed\) return;/);
  assert.match(calendar, /initialStartDate=\{selectedKey\}/);
  assert.match(calendar, /creationStatus=\{canCreatePending \? "pending" : "confirmed"\}/);
  assert.match(calendar, /canChooseConfirmed: canCreatePending && canCreateConfirmed/);
  assert.doesNotMatch(calendar, /startDate: selectedKey, creationStatus/);
  assert.match(calendar, /openEventDetails\(summary, "projects"\)/);
  assert.match(form, /dialog\.showModal\(\)/);
  assert.match(form, /aria-labelledby="event-create-sheet-title"/);
  assert.match(form, /sheet\?\.canChooseConfirmed/);
  assert.match(dock, /singleActionLabel \? null :/);
  assert.match(dock, /mobile-dock-home-rail/);
  assert.match(dock, /mobile-dock-pages-clip/);
  assert.match(dock, /return createPortal\(/);
  assert.match(read("app/events-calendar/page.jsx"), /event-request-wizard.css/);
});
test("mobile dock follows approved task layout and motion", () => {
  assert.match(css, /--events-add-dock-side-w: var\(--mobile-home-block-w/);
  assert.match(css, /grid-template-columns: var\(--events-add-dock-side-w\) minmax\(0, 1fr\) var\(--events-add-dock-side-w\)/);
  assert.match(css, /filter: blur\(3.5px\)/);
  assert.match(css, /border-radius: 50% !important/);
  assert.match(css, /rotate\(45deg\)/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(css, /events-add-menu::(?:after|before)/);
  assert.match(dock, /inert=\{!open\}/);
});
test("the selected creation type reaches the wizard and create request, not edits", () => {
  assert.match(page, /!editId && resolvedSearch\?\.creationStatus === "confirmed"/);
  assert.match(page, /creationStatus=\{creationStatus\}/);
  assert.match(form, /!editingId && selectedCreationStatus === "confirmed"/);
  assert.match(form, /creationStatus: createConfirmed \? "confirmed" : "pending"/);
  assert.doesNotMatch(form, /confirmationPassword|Confirmed after Admin authorization/);
  assert.match(page, /creationStatus === "confirmed" \? "events.requests.create_confirmed"/);
  assert.match(calendar, /canCreateConfirmed = hasRequestPage && featureAllowed\(account, "events.requests.create_confirmed"\)/);
  assert.match(calendar, /beginConfirmation[\s\S]*?setAuthorization\(\{ title: "Confirm Event"/);
  assert.match(form, /Create Confirmed Event/);
});
test("Users Center exposes an explicit Create Event (Confirmed) grant with no legacy inheritance", () => {
  const key = "events.requests.create_confirmed";
  assert.ok(ACTIVE_PILOT_FEATURE_KEYS.includes(key));
  assert.deepEqual(FEATURE_DEFINITIONS.find(row => row.key === key),
    { module: "events.requests", key, label: "Create Event (Confirmed)" });
  assert.equal(legacyFeaturePreview({ isEnabled: true, accessLevel: "admin" }, key), false);
  assert.equal(featureAllowed({ featureAccess: { mode: "legacy" } }, key), false);
  assert.equal(featureAllowed({ featureAccess: { mode: "enforced", grants: { "events.requests.workflow": { allowed: true } } } }, key), false);
});

test("creation endpoint requires session, page/view and explicit Confirmed grant; pending and existing workflow stay separate", async () => {
  const code = route.replace(/^import [\s\S]*?;\n/gm, "").replace(/^export /gm, "");
  const allow = { allowed: true, scope: "all" };
  const deny = { allowed: false, scope: "all" };
  const key = "events.requests.create_confirmed";
  const view = "events.requests.view";
  const workflow = "events.requests.workflow";
  let featureAccess, pageEnabled = true, signedIn = true, canEdit = false, writes = [], notifications = 0, transitions = 0;
  const post = vm.runInNewContext(code + "\nPOST", {
    NextResponse: { json: (payload, options) => ({ payload, status: options.status ?? 200 }) },
    getDirectAccountGate: async () => signedIn && pageEnabled
      ? { ok: true, account: { id: "member-fixture", featureAccess } }
      : { ok: false, status: signedIn ? 403 : 401 },
    featureGate: (gate, feature) => ({ ok: featureAllowed(gate.account, feature), status: 403 }),
    directPageMutationAccess: () => canEdit,
    createEventRequest: async (payload, account, status, options) => { writes.push({ payload, member: account.id, status, basicOnly: options.basicOnly }); return { id: "event-fixture", status }; },
    eventWorkflowTransition: () => ({ to: "in_progress" }),
    assertEventRequestScope: async () => {},
    transitionEventRequest: async () => { transitions++; return {}; },
    verifyEventsAuthorizationToken: token => { if (token !== "verified-workflow-token") throw Object.assign(new Error("Workflow authentication required"), { status: 403 }); },
    eventsDataError: e => ({ status: e.status || 500, error: e.message }),
    after: () => { notifications++; },
  });
  const configure = grants => { featureAccess = { mode: "enforced", grants }; };
  const call = (body = {}) => post(new Request("https://example.test/next/api/events/mutations-direct", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "create-event", creationStatus: "confirmed", basicOnly: true, payload: { eventName: "QA Tech Day" }, ...body }),
  }));
  configure({ [view]: allow, [key]: allow });
  signedIn = false; assert.equal((await call()).status, 401); signedIn = true;
  pageEnabled = false; assert.equal((await call()).status, 403); pageEnabled = true;
  configure({ [view]: deny, [key]: allow }); assert.equal((await call()).status, 403);
  configure({ [view]: allow, "events.requests.create": allow, [workflow]: allow }); assert.equal((await call()).status, 403);
  configure({ [view]: allow, [key]: deny }); assert.equal((await call()).status, 403);
  featureAccess = { mode: "legacy" }; canEdit = true; assert.equal((await call()).status, 403);
  assert.equal(writes.length, 0);
  configure({ [view]: allow, [key]: allow }); canEdit = false;
  assert.equal((await call()).status, 201);
  assert.equal(writes[0].status, "in_progress");
  assert.equal(writes[0].basicOnly, true);
  assert.equal(writes[0].member, "member-fixture");
  assert.equal(notifications, 1);
  assert.equal((await call({ creationStatus: undefined })).status, 403);
  assert.equal((await call({ creationStatus: "invalid" })).status, 400);
  const existing = { action: "workflow-transition", eventId: "12345678-abcd-4234-8222-123456789abc", targetStatus: "in_progress" };
  canEdit = true;
  assert.equal((await call(existing)).status, 403);
  assert.equal(transitions, 0);
  configure({ [view]: allow, "events.requests.create": allow, [workflow]: allow });
  assert.equal((await call({ creationStatus: undefined })).status, 201);
  assert.equal(writes[1].status, "submitted");
  assert.equal((await call(existing)).status, 403);
  assert.equal(transitions, 0);
  assert.equal((await call({ ...existing, authorizationToken: "verified-workflow-token" })).status, 200);
  assert.equal(transitions, 1);
  assert.match(data, /writeRow.status = initialStatus === "in_progress" \? "in_progress" : "submitted"/);
  assert.equal(eventConfirmation("submitted"), "pending");
  assert.equal(eventConfirmation("in_progress"), "confirmed");
  assert.match(data, /patch.status = normalizeStatus\(existing\?\.status\)/);
});
