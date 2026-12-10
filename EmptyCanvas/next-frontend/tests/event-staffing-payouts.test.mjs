import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parsePayoutAmount,payoutMoney,paymentSheetRows,readyForPayout } from "../lib/event-staffing-payouts.mjs";
const raw={id:"x",response:"confirmed",attendance:"present",approvedAttendance:"present",state:"approved",amount:55050};
test("EGP decimal entry is exact and supports Arabic keyboards",()=>{
  assert.equal(parsePayoutAmount("550.50"),55050);
  assert.equal(parsePayoutAmount("٥٥٠٫٥"),55050);
  assert.equal(parsePayoutAmount("۵۵۰.۵"),55050);
  assert.equal(parsePayoutAmount("0"),0);
  for (const value of ["","-1","1e3","1.001","1000001","2..0"]) assert.equal(parsePayoutAmount(value),null);
  assert.equal(payoutMoney(160050),"1,600.50");
});
test("print filtering excludes ineligible, changed, unapproved, paid and zero amount",()=>{
  assert.ok(readyForPayout(raw));
  const late={...raw,id:"late",attendance:"late",approvedAttendance:"late"};
  assert.deepEqual(paymentSheetRows([raw,late,{...raw,attendance:"late"},{...raw,attendance:"absent"},
    {...raw,attendance:"excused"},{...raw,state:"paid"},{...raw,state:"draft"},
    {...raw,response:"declined"},{...raw,amount:0},{...raw,amount:null}]).map(r=>r.id),["x","late"]);
});
test("server revalidates payouts and separates print from writes",()=>{
  const route=fs.readFileSync(new URL("../app/api/events/[id]/payouts/route.js",import.meta.url),"utf8");
  assert.match(route,/events\.team\.payout_view/);
  assert.match(route,/event_staffing_payout_write/);
  assert.match(route,/paymentSheetRows\(rows\)/);
  assert.match(route,/private, no-store/);
  assert.match(route,/canPrepare \|\| canAccount/);
  assert.doesNotMatch(route,/bank_account|email|notification|sendMessage/i);
});

test("payout permissions are explicit, scoped and do not leak into Team read-only",async()=>{
  const { featureAllowed, ACTIVE_PILOT_FEATURE_KEYS }=await import("../lib/feature-permissions-registry.js");
  const keys=["events.team.payout_view","events.team.payout_prepare","events.team.payout_accounts"];
  const grant={allowed:true,scope:"all"};
  const account={featureAccess:{mode:"enforced",grants:{"events.team.view":grant}}};
  for(const key of keys){
    assert.ok(ACTIVE_PILOT_FEATURE_KEYS.includes(key));
    assert.equal(featureAllowed(account,key),false);
    assert.equal(featureAllowed({},key),false);
  }
  account.featureAccess.grants[keys[0]]=grant;
  account.featureAccess.grants[keys[1]]=grant;
  assert.equal(featureAllowed(account,keys[0]),true);
  assert.equal(featureAllowed(account,keys[1]),true);
  assert.equal(featureAllowed(account,keys[2]),false);
  account.featureAccess.grants[keys[2]]={allowed:true,scope:"own"};
  assert.equal(featureAllowed(account,keys[2]),false);
});
