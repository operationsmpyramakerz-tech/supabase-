import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { EVENT_TEAM_PAYMENT_METHODS, normalizeRegistrationId, publicRegistrationPayment } from "../lib/event-team-registration-policy.mjs";
import { parseEventTeamProfileImage, PUBLIC_TEAM_PROFILE_PHOTO_MAX_BYTES } from "../lib/event-team-public-image-policy.mjs";

test("the required selection accepts one supported method, including explicit none", () => {
  assert.deepEqual(EVENT_TEAM_PAYMENT_METHODS.map(method => method.key), ["instapay", "wallet", "none"]);
  assert.equal(publicRegistrationPayment({}).ok, false);
  assert.equal(publicRegistrationPayment({ paymentMethod: "cash" }).ok, false);
  assert.equal(publicRegistrationPayment({ paymentMethod: "instapay", instapay: "   " }).ok, false);
  assert.equal(publicRegistrationPayment({ paymentMethod: "wallet", wallet: "0".repeat(121) }).ok, false);
  assert.equal(publicRegistrationPayment({ paymentMethod: "wallet", wallet: { account: "unusable" } }).ok, false);
  assert.deepEqual(publicRegistrationPayment({ paymentMethod: "none", instapay: "old", wallet: "old" }), { ok: true, method: "none", instapay: "", wallet: "" });
  assert.deepEqual(publicRegistrationPayment({ paymentMethod: "instapay", instapay: "01 000", wallet: "old" }), { ok: true, method: "instapay", instapay: "01000", wallet: "" });
  assert.deepEqual(publicRegistrationPayment({ paymentMethod: "wallet", wallet: "01 000", instapay: "old" }), { ok: true, method: "wallet", instapay: "", wallet: "01000" });
});

test("Arabic and Persian digits normalize, including leading zeros; length remains available for server validation", () => {
  assert.equal(normalizeRegistrationId("٠١ ۲۳٤٥٦٧٨٩٠١٢٣"), "01234567890123");
  assert.equal(normalizeRegistrationId("0".repeat(15)).length, 15);
});

test("profile-photo policy accepts raster only and caps image bytes", () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
  assert.equal(parseEventTeamProfileImage("data:image/png;base64," + png.toString("base64")).mime, "image/png");
  assert.throws(() => parseEventTeamProfileImage("data:image/svg+xml;base64,PHN2Zz4="), /invalid image/i);
  const oversized = Buffer.concat([png, Buffer.alloc(PUBLIC_TEAM_PROFILE_PHOTO_MAX_BYTES)]);
  assert.throws(() => parseEventTeamProfileImage("data:image/png;base64," + oversized.toString("base64")), { status: 413 });
});

test("the migration grants no browser role access to the private bucket", async () => {
  const sql = await readFile(new URL("../sql/2026-12-13-event-team-registration-design.sql", import.meta.url), "utf8");
  assert.match(sql, /'event-team-profile-photos', 'event-team-profile-photos', false/);
  assert.match(sql, /as restrictive for all to anon, authenticated/);
  assert.match(sql, /with check \(bucket_id <> 'event-team-profile-photos'\)/);
  const photo = await readFile(new URL("../lib/event-team-profile-photo.js", import.meta.url), "utf8");
  assert.match(photo, /assertPrivateStorageBucket\(BUCKET\)/);
  assert.match(photo, /createSignedDownloadUrl\(path, \{ bucketName: BUCKET, expiresIn: 180 \}\)/);
});
