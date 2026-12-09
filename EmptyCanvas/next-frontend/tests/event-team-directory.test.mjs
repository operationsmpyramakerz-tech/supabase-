import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesTeamMember, TEAM_MEMBER_DIRECTORY_COLUMNS, teamMemberDirectoryView } from "../lib/event-team-directory.mjs";

const member = { id: "test", role: "instructor", name: "Sample", station: "Robotics", governorate: "Alexandria", phone: "000", email: "sample@example.test", isActive: true, nationalId: "test-id", instapay: "test-pay", wallet: "test-wallet", idPhotoUrl: "test-url", notes: "test-notes" };
const source = file => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("directory readers get an allowlist of fields, never identity documents or payment information", () => {
  assert.deepEqual(Object.keys(teamMemberDirectoryView(member)), ["id","role","name","phone","email","governorate","station","isActive"]);
  assert.equal(teamMemberDirectoryView(member, true).nationalId, "test-id");
  assert.equal("idPhotoUrl" in teamMemberDirectoryView(member, "true"), false);
  assert.doesNotMatch(TEAM_MEMBER_DIRECTORY_COLUMNS, /national_id|id_photo_url|instapay|wallet|notes/);
});
test("lookups use role and relevant directory fields only", () => {
  assert.equal(matchesTeamMember(member, "instructor", " robotics "), true);
  assert.equal(matchesTeamMember(member, "instructor", "test-pay"), false);
  assert.equal(matchesTeamMember(member, "usher", "Sample"), false);
});
test("the page loader and API guard private fields with existing Events edit permissions", () => {
  assert.match(source("app/event-team/page.jsx"), /const canManagePrivate = canMutateTeam && featureAllowed\(gate.account, "events.team.member_edit"\)/);
  assert.match(source("app/api/events/team/route.js"), /const canManagePrivate = directPageMutationAccess[\s\S]*?featureGate\(gate, "events.team.member_edit"\).ok;[\s\S]*?listEventTeamMembers\(\{ canManagePrivate \}\)/);
  assert.match(source("lib/event-team-data.js"), /select: canManagePrivate === true \? "\*" : TEAM_MEMBER_DIRECTORY_COLUMNS/);
});
test("role tabs, quick profile, and registration coexist with no legacy table", () => {
  const client = source("components/events/EventTeamClient.jsx");
  assert.match(client, /<ConnectedOrderStatusTabs/);
  assert.match(client, /Registration link/);
  assert.match(client, /role="tabpanel"/);
  assert.match(client, /canUpdateMember && \(selected.nationalId/);
  assert.doesNotMatch(client, /<table/);
});
