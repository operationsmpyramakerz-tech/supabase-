import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const withoutImports = (code) => code.replace(/^import\s+(?:[\s\S]*?\s+from\s+)?["'][^"']+["'];\n/gm, "").replace(/^export /gm, "");
const id = "e692386b-3314-4482-a35f-9fa2b514deb3";

test("status update writes only is_active, validates input, and reports missing components", async () => {
  const writes = [];
  let cacheClears = 0;
  let stored = { id, is_active: true, name: "Concurrent edit", default_quantity: 0 };
  const ctx = vm.createContext({
    updateById: async (table, target, patch) => {
      writes.push([table, target, { ...patch }]);
      return stored && Object.assign(stored, patch);
    },
  });
  const data = source("lib/events-data.js");
  const code = data.slice(data.indexOf("export async function setEventComponentStatus"), data.indexOf("export async function deleteEventComponent"));
  const fn = vm.runInContext(withoutImports(code) + ";setEventComponentStatus", Object.assign(ctx, {
    uuid: (value) => value === id ? value : "",
    componentsTable: () => "event_components",
    clearEventsCache: () => { cacheClears++; },
    serializeComponent: (row) => ({ ...row }),
  }));
  assert.equal((await fn(id, false)).name, "Concurrent edit");
  assert.equal((await fn(id, true)).default_quantity, 0);
  assert.deepEqual(writes, [
    ["event_components", id, { is_active: false }],
    ["event_components", id, { is_active: true }],
  ]);
  assert.equal(cacheClears, 2);
  await assert.rejects(fn(id, "false"), { status: 400 });
  await assert.rejects(fn("invalid", false), { status: 400 });
  assert.equal(writes.length, 2);
  stored = null;
  await assert.rejects(fn(id, false), { status: 404 });
  assert.equal(cacheClears, 2);
});

test("status endpoint uses Event Components edit grant and component-bound admin authorization", async () => {
  let role = "view";
  let editGranted = true;
  const writes = [];
  const ctx = vm.createContext({
    NextResponse: { json: (payload, init) => ({ payload, status: init.status ?? 200 }) },
    getDirectAccountGate: async (pages) => {
      assert.equal(pages.join(","), "Event Components");
      return { ok: true, account: { role } };
    },
    featureGate: (_gate, key) => {
      assert.ok(["events.components.view", "events.components.edit"].includes(key));
      return { ok: key !== "events.components.edit" || editGranted, status: 403 };
    },
    directPageMutationAccess: (account) => account.role !== "view",
    hasEventComponentsAdminAccess: (account) => account.role === "admin",
    verifyEventsAuthorizationToken: (token, _account, scope, claims) => {
      assert.equal(scope, "events-component-edit");
      assert.equal(claims.componentId, id);
      if (token !== id) throw Object.assign(new Error("Missing or invalid authorization"), { status: 403 });
    },
    setEventComponentStatus: async (target, value) => {
      writes.push([target, value]);
      return { id: target, isActive: value };
    },
    eventsDataError: (error) => ({ status: error.status, message: error.message }),
  });
  const post = vm.runInContext(withoutImports(source("app/api/events/mutations-direct/route.js")) + ";POST", ctx);
  const request = (patch = {}) => post({ json: async () => ({
    action: "set-component-status", componentId: id, payload: { isActive: false }, ...patch,
  }) });
  assert.equal((await request()).status, 403);
  role = "edit";
  editGranted = false;
  assert.equal((await request({ authorizationToken: id })).status, 403);
  editGranted = true;
  assert.equal((await request()).status, 403);
  assert.equal((await request({ authorizationToken: "another-component" })).status, 403);
  assert.equal(writes.length, 0);
  assert.equal((await request({ authorizationToken: id })).payload.component.isActive, false);
  role = "admin";
  assert.equal((await request({ payload: { isActive: true } })).payload.component.isActive, true);
  assert.deepEqual(writes, [[id, false], [id, true]]);
});
