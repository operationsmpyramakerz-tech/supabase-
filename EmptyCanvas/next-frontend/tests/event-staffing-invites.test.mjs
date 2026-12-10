import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { inviteDetails, inviteUrl, renderStaffingInviteEmail, validInviteToken } from "../lib/event-staffing-invite.mjs";

test("use a trusted HTTPS origin; keep the random capability in the fragment", () => {
  const token = randomBytes(32).toString("base64url");
  const u = new URL(inviteUrl("https://example.test/some/path?x=y", token));
  assert.equal(u.pathname, "/next/staffing-invitation");
  assert.equal(u.search, "");
  assert.equal(u.hash, "#" + token);
  assert.ok(validInviteToken(token));
  assert.throws(() => inviteUrl("http://example.test", token));
  assert.throws(() => inviteUrl("https://user:pass@example.test", token));
  assert.throws(() => inviteUrl("https://example.test", "bad-token"));
});
const row = { name:"<Noor>", email:"noor@example.test", event:"<Event>", role:"instructor",
  station:"Robotics & Design", day:"2027-01-03", start:"09:00:00", end:"13:00:00", venue:"Lab",
  governorate:"Cairo", password:"must-not-appear" };
test("format the duty date and local Cairo clock time", () => {
  assert.deepEqual(inviteDetails(row), ["<Event>", "Instructor · Robotics & Design",
    "3 Jan 2027 · 9:00 AM to 1:00 PM (Cairo)", "Lab · Cairo"]);
});
test("send only shift details and a reply link, escaping HTML", () => {
  const mail = renderStaffingInviteEmail(row,"https://example.test/next/staffing-invitation#a");
  assert.equal(mail.to,"noor@example.test");
  assert.match(mail.html,/&lt;Noor&gt;/);
  assert.match(mail.html,/Robotics &amp; Design/);
  assert.doesNotMatch(mail.html,/<Noor>|<Event>|must-not-appear|username|Password/);
  assert.match(mail.text, /don’t need an ERP account/);
});
