import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Actual route, enrollment, hashing, serialization and storage policy;
// replace only the ERP authorization and Supabase transport boundaries.
const state = {
  members: new Map(), accounts: new Map(), objects: new Map(), actorId: randomUUID(),
  denied: new Set(), mutate: true, auth: true, failAccount: false, signCalls: 0,
};
const origin = "https://fixture.test";
const db = (table) => table === "event_team_members" ? state.members : state.accounts;
const publicStore = {
  select: async (table, query) => [...db(table).values()].filter(row => !query.national_id || query.national_id === `eq.${row.national_id}`),
  selectById: async (table, id) => db(table).get(id),
  insert: async (table, fields) => {
    if (table === "event_team_public_accounts" && state.failAccount) {
      throw Object.assign(new Error("synthetic database failure"), { status: 500 });
    }
    const id = randomUUID();
    const value = { id, ...fields };
    db(table).set(id, value);
    return value;
  },
  updateById: async (table, id, patch) => {
    const row = db(table).get(id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  deleteById: async (table, id) => {
    const row = db(table).get(id);
    db(table).delete(id);
    return row;
  },
  assertPrivateStorageBucket: async bucket => assert.equal(bucket, "event-team-profile-photos"),
  uploadStorageObject: async (path, bytes, { bucketName }) => {
    state.objects.set(path, { bytes, bucketName });
    return { publicUrl: `${origin}/legacy/${path}` };
  },
  createSignedDownloadUrl: async (path, opts) => {
    ++state.signCalls;
    assert.deepEqual(opts, { bucketName: "event-team-profile-photos", expiresIn: 180 });
    assert.equal(state.objects.get(path)?.bucketName, opts.bucketName);
    return { signedUrl: `${origin}/signed/${path}` };
  },
  deleteStorageObjects: async paths => paths.forEach(path => state.objects.delete(path)),
  rpc: async () => { throw new Error("unexpected RPC"); },
};
const mocks = {
  "server-only": {},
  "next/server": { NextResponse: { json: Response.json, redirect: (url, opts) => new Response(null, { ...opts, headers: { ...opts.headers, Location: url } }) } },
  "./supabase-rest": publicStore,
  "./users-center-email": { sendStaffingInviteMessage: async () => { throw new Error("must not send mail"); } },
  "../../../../lib/events-data": { listEvents: async () => [] },
  "../../../../lib/events-read-policy": { eventCalendarList: events => events },
  "../../../../lib/order-action-auth": { directPageMutationAccess: () => state.mutate },
  "../../../../lib/products-auth": { getDirectAccountGate: async () => state.auth ? { ok: true, account: { id: state.actorId } } : { ok: false, status: 401 } },
  "../../../../lib/feature-permissions-server": { featureGate: (_, key) => ({ ok: !state.denied.has(key), status: 403 }) },
};
globalThis.eventTeamAccountTestMocks = mocks;
registerHooks({ resolve(specifier, ctx, next) {
  if (Object.hasOwn(mocks, specifier)) {
    const source = Object.keys(mocks[specifier]).map(key => `export const ${key}=globalThis.eventTeamAccountTestMocks[${JSON.stringify(specifier)}][${JSON.stringify(key)}];`).join("");
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  }
  if (specifier.startsWith(".") && !/\.(?:mjs|js)$/.test(specifier)) return next(`${specifier}.js`, ctx);
  return next(specifier, ctx);
} });

const { POST, GET } = await import("../app/api/events/team/route.js");
const { loginPublicEventTeamMember } = await import("../lib/event-team-public-auth.js");
const post = (action, payload, id) => POST(new Request(`${origin}/next/api/events/team`, { method: "POST", body: JSON.stringify({ action, payload, id }) }));
const photoGet = (id, param = "idPhotoFor") => GET(new Request(`${origin}/next/api/events/team?${param}=${id}`));
const mockImage = "data:image/png;base64," + Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex").toString("base64");
const sample = { name: "Sample Team Member", email: "fixture@example.test", phone: "01234567890", governorate: "Cairo",
  profilePhotoDataUrl: mockImage, idPhotoDataUrl: mockImage, nationalId: "01234567890123", password: "fixture-pass-123", confirmPassword: "fixture-pass-123", paymentMethod: "none" };
test("Add makes an active login account without a session or plain password, and protects the ID photo", async () => {
  const result = await post("create-member-account", { ...sample, isActive: false, notes: "Fixture", email: "sample@example.test", idPhotoDataUrl: mockImage, profilePhotoDataUrl: mockImage, instapay: "ignore" });
  assert.equal(result.status, 201, JSON.stringify(await result.clone().json()));
  assert.equal(result.headers.get("set-cookie"), null);
  const response = await result.json();
  const { id } = response.member;
  assert.equal(response.member.idPhotoUrl, `/next/api/events/team?idPhotoFor=${id}`);
  assert.doesNotMatch(JSON.stringify(response), /fixture-pass|password_hash|data:image|identity\//);
  const saved = state.members.get(id);
  const account = [...state.accounts.values()][0];
  assert.equal(saved.is_active, true);
  assert.equal(saved.created_by_user_id, state.actorId);
  assert.equal(saved.registration_payment_method, "none");
  assert.equal(saved.instapay, null);
  assert.equal(saved.wallet, null);
  assert.equal(account.recovery_email, "sample@example.test");
  assert.equal(account.last_login_at, undefined);
  assert.match(account.password_hash, /^scrypt\$/);
  assert.equal(account.member_id, id);
  assert.equal(saved.notes, "Fixture");
  assert.match(saved.id_photo_url, /^identity\//);
  assert.match(saved.profile_photo_path, /^profiles\//);
  assert.equal((await photoGet(id)).status, 302);
  const profilePhoto = await (await photoGet(id, "profilePhotoFor")).json();
  assert.match(profilePhoto.photoUrl, /\/profiles\//);
  state.denied.add("events.team.member_edit");
  const before = state.signCalls;
  assert.equal((await photoGet(id)).status, 403);
  assert.equal(state.signCalls, before);
  state.denied.clear();
  const signedIn = await loginPublicEventTeamMember(sample);
  assert.equal(signedIn.profile.paymentMethod, "none");
  assert.match(signedIn.profile.idPhotoUrl, /\/signed\/identity\//);
  await assert.rejects(loginPublicEventTeamMember({ ...sample, password: "not-it" }), { code: "INVALID_LOGIN" });
  const previousPath = saved.id_photo_url;
  assert.equal((await post("update-member", { name: saved.name, isActive: true, idPhotoDataUrl: mockImage }, id)).status, 200);
  assert.notEqual(saved.id_photo_url, previousPath);
  assert.equal(state.objects.has(previousPath), false);
  const currentPath = saved.id_photo_url;
  const update = await post("update-member", { name: saved.name, isActive: false, idPhotoUrl: response.member.idPhotoUrl }, id);
  assert.equal(update.status, 200);
  assert.equal(saved.id_photo_url, currentPath);
  await assert.rejects(loginPublicEventTeamMember(sample), { code: "INACTIVE_MEMBER" });
});

test("reject mismatches, duplicate IDs, missing access, and invalid photos before new writes", async () => {
  const size = state.members.size;
  const objects = state.objects.size;
  const form = { ...sample, nationalId: "01234567890124" };
  for (const key of ["name", "email", "phone", "governorate", "profilePhotoDataUrl", "idPhotoDataUrl", "nationalId", "password", "confirmPassword", "paymentMethod"]) {
    const invalid = await post("create-member-account", { ...form, [key]: "" });
    assert.equal(invalid.status, 400, key);
    assert.notEqual((await invalid.json()).error, "", key);
  }
  assert.equal((await post("create-member-account", { ...form, governorate: "Not a governorate" })).status, 400);
  assert.equal((await post("create-member-account", { ...form, nationalId: "1" })).status, 400);
  assert.equal((await post("create-member-account", { ...form, paymentMethod: "wallet" })).status, 400);
  assert.equal((await post("create-member-account", { ...form, confirmPassword: "wrong" })).status, 400);
  assert.equal((await post("create-member-account", { ...form, idPhotoDataUrl: "data:image/png;base64,PHN2Zz4=" })).status, 400);
  assert.equal((await post("create-member-account", { ...sample, idPhotoDataUrl: mockImage })).status, 409);
  state.denied.add("events.team.photo_upload");
  assert.equal((await post("create-member-account", { ...form, idPhotoDataUrl: mockImage })).status, 403);
  assert.equal((await post("create-member-account", { ...form, profilePhotoDataUrl: mockImage })).status, 403);
  state.denied.clear();
  state.denied.add("events.team.member_create");
  assert.equal((await post("create-member-account", form)).status, 403);
  state.denied.clear();
  state.mutate = false;
  assert.equal((await post("create-member-account", form)).status, 403);
  state.mutate = true;
  state.auth = false;
  assert.equal((await post("create-member-account", form)).status, 401);
  state.auth = true;
  assert.equal(state.members.size, size);
  assert.equal(state.objects.size, objects);
});

test("an account insert failure cleans up the new member and both photos", async () => {
  const counts = [state.members.size, state.accounts.size, state.objects.size];
  state.failAccount = true;
  const result = await post("create-member-account", { ...sample, nationalId: "01234567890125", idPhotoDataUrl: mockImage, profilePhotoDataUrl: mockImage });
  state.failAccount = false;
  assert.equal(result.status, 500);
  assert.doesNotMatch(JSON.stringify(await result.json()), /database failure|01234567890125/);
  assert.deepEqual([state.members.size, state.accounts.size, state.objects.size], counts);
});
