import test from "node:test";
import assert from "node:assert/strict";
import { eventTeamLinkEmail,normalizePortalEmail } from "../lib/event-team-portal-links.mjs";

test("Event Team account email carries only an HTTPS fragment capability",()=>{
  const token="X".repeat(43);
  for (const kind of ["reset","email"]) {
    const mail=eventTeamLinkEmail({recipient:"member@example.test",kind,token,origin:"https://erp.example.test/inapp"});
    assert.ok(mail.text.includes("https://erp.example.test/next/event-team/join/instructor#"+kind+"="+token));
    assert.match(mail.text,/once and expires in 30 minutes/);
    assert.doesNotMatch(mail.text,/scrypt\$|Registered Password/);
  }
  assert.throws(()=>eventTeamLinkEmail({recipient:"member@example.test",kind:"reset",token,origin:"http://erp.example.test"}));
  assert.throws(()=>eventTeamLinkEmail({recipient:"member@example.test",kind:"reset",token:"oops",origin:"https://erp.example.test"}));
  assert.equal(normalizePortalEmail("  Member@Example.Test "),"member@example.test");
  assert.equal(normalizePortalEmail("name@"),"");
});
