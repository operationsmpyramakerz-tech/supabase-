import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encodeSignaturePng, SIGNATURE_WIDTH, SIGNATURE_PIXELS } from "../lib/signature-image-policy.mjs";
const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const migration = file => readFileSync(new URL("../sql/" + file, import.meta.url), "utf8");
const assertOk = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result.request; };
const assertCode = (result, code) => assert.deepEqual(result, { ok: false, code });
const json = JSON.stringify;
function ink(offset) {
  const bytes = Buffer.alloc(SIGNATURE_PIXELS);
  for (let x = 40; x < 400; x++) {
    const y = 75 + Math.floor(Math.sin(x/15 + offset)*20);
    for (let i=0;i<4;i++) bytes[(y+i)*SIGNATURE_WIDTH+x]=255;
  }
  return encodeSignaturePng(bytes.toString("base64"));
}

test("PostgreSQL approval lifecycle, signatures, permission gates, history, and idempotent migration", async () => {
  const db = new PGlite();
  try {
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
    await assert.rejects(db.exec(migration("2026-11-30-approval-engine-v1.sql")), /Install ERP Signature Foundation V1 first/);
    await db.exec("ROLLBACK");
    await db.exec(migration("2026-11-30-signature-foundation-v1.sql"));
    await db.exec(migration("2026-11-30-approval-engine-v1.sql"));
    await db.exec(migration("2026-11-30-approval-engine-v1.sql"));
    const query = async (name, args) => (await db.query("SELECT public."+name+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result", args)).rows[0].result;
    const doc = { title:"Mixed Arabic اختبار 80%", qty:2 };
    const action = "orders.review";
    const owner = "owner1";
    const approvers = ["first","second"].map(memberId=>({ memberId,label:memberId }));
    const policy = mode => ({ mode, approvers, policyRevision:"v1" });
    const start = (subject,mode="single",expected=null,operation="submit",current=doc,actor=owner,customPolicy=policy(mode)) =>
      query("erp_approval_start_v1",[action,subject,owner,actor,actor,json(current),json(customPolicy),expected,operation]);
    const decide = (req,actor,version=null,decision="approve",reason=null,confirmed=true,current=doc,expected=req.documentRevision,subject=req.subjectKey) =>
      query("erp_approval_decide_v1",[req.id,action,subject,actor,actor,decision,reason,confirmed,expected,version,owner,json(current)]);
    const get = (req,actor=owner,withDoc=false,withInk=false,current=doc,subject=req.subjectKey) =>
      query("erp_approval_get_v1",[req.id,action,subject,actor,withDoc,withInk,owner,json(current)]);
    const save = (actor,old,image) => query("erp_signature_save_v1",[actor,old,image.png,image.digest,"draw"]);
    await db.exec("SET ROLE anon");
    await assert.rejects(start("anonymous"),/permission denied/);
    await db.exec("RESET ROLE; SET ROLE authenticated");
    await assert.rejects(start("client"),/permission denied/);
    await db.exec("RESET ROLE; SET ROLE service_role");
    await assert.rejects(db.query("SELECT * FROM erp_approvals_private.requests"),/permission denied/);
    await assert.rejects(db.query("SELECT * FROM erp_signatures_private.versions"),/permission denied/);
    const a = ink(0), b=ink(1), newer=ink(2);
    const first=(await save("first",null,a)).version, second=(await save("second",null,b)).version;
    const single=assertOk(await start("ORD-1"));
    assert.equal(single.requiredCount,1);
    assert.equal(single.approvedCount,0);
    assertCode(await start("ORD-1"),"request_changed");
    assert.equal((await start("ORD-1","single",single.id)).created,false);
    assertCode(await get(single,"intruder"),"not_found");
    assertCode(await get(single,owner,false,false,doc,"ORD-2"),"not_found");
    assertCode(await decide(single,"intruder",first),"not_found");
    assertCode(await decide(single,"first",first,"approve",null,true,doc,single.documentRevision,"ORD-2"),"not_found");
    assertCode(await decide(single,"first",first,"approve",null,false),"confirmation_required");
    assertCode(await decide(single,"first",first,"approve",null,true,{...doc,qty:3}),"revision_changed");
    assertCode(await decide(single,"first",first,"approve",null,true,doc,"a".repeat(64)),"revision_changed");
    assertCode(await decide(single,"first",second),"signature_changed");
    const unsigned=assertOk(await start("ORD-unsigned","single",null,"submit",doc,owner,{mode:"single",approvers:[{memberId:"unsigned"}]}));
    assertCode(await decide(unsigned,"unsigned"),"signature_required");
    const signed=assertOk(await decide(single,"first",first));
    assert.equal(signed.status,"approved");
    assert.equal(signed.approvedCount,1);
    assertCode(await decide(single,"second",second),"request_closed");
    const replaced=(await save("first",first,newer)).version;
    const historical=assertOk(await get(single,owner,true,true));
    assert.equal(historical.verifiedCurrentApproval,true);
    assert.equal(historical.decisions[0].signatureVersion,first);
    assert.equal(historical.decisions[0].signaturePng,a.png);
    assert.equal(historical.decisions[0].signatureDigest,a.digest);
    assert.deepEqual(historical.documentSnapshot,doc);
    assert.equal("signaturePng" in assertOk(await get(single)).decisions[0],false);
    assert.equal(assertOk(await get(single,owner,false,false,{...doc,qty:3})).effectiveStatus,"reapproval_required");
    assert.equal(assertOk(await get(single,owner,false,false,{...doc,qty:3})).verifiedCurrentApproval,false);
    const changed={...doc,qty:3};
    const fresh=assertOk(await start(single.subjectKey,"parallel",single.id,"reconcile",changed));
    assert.equal(fresh.cycle,2); assert.equal(fresh.previousRequestId,single.id);
    assert.equal(assertOk(await get(single)).isCurrent,false);
    assert.equal(assertOk(await get(single)).verifiedCurrentApproval,false);
    assertCode(await decide(single,"first",replaced),"request_closed");
    assertCode(await decide(fresh,"first",first,"approve",null,true,changed),"signature_changed");
    assert.equal(assertOk(await decide(fresh,"second",second,"approve",null,true,changed)).status,"pending");
    assertCode(await decide(fresh,"second",second,"approve",null,true,changed),"already_decided");
    assert.equal(assertOk(await decide(fresh,"first",replaced,"approve",null,true,changed)).status,"approved");
    const sequence=assertOk(await start("ORD-sequence","sequential"));
    assertCode(await decide(sequence,"second",second),"waiting_for_previous");
    assert.equal(assertOk(await decide(sequence,"first",replaced)).status,"pending");
    assertCode(await decide(sequence,"second",null,"return"," "),"reason_required");
    assert.equal(assertOk(await decide(sequence,"second",null,"return","Missing info")).status,"returned");
    assertCode(await start(sequence.subjectKey,"sequential",sequence.id,"submit",changed,"first"),"owner_required");
    assert.equal((await start(sequence.subjectKey,"sequential",sequence.id,"reconcile",changed)).created,false);
    const resub=assertOk(await start(sequence.subjectKey,"sequential",sequence.id,"submit",changed));
    assert.equal(resub.cycle,2);
    assert.equal(resub.approvedCount,0);
    assertCode(await decide(resub,"second",second,"approve",null,true,changed),"waiting_for_previous");
    assert.equal(assertOk(await decide(resub,"first",replaced,"approve",null,true,changed)).status,"pending");
    assert.equal(assertOk(await decide(resub,"second",second,"approve",null,true,changed)).status,"approved");
    const reject=assertOk(await start("ORD-reject","parallel"));
    assert.equal(assertOk(await decide(reject,"first",null,"reject","Not approved")).status,"rejected");
    assertCode(await start(reject.subjectKey,"parallel",reject.id,"submit",changed),"rejected_terminal");
    assertCode(await start("legacy","single",null,"reconcile",changed),"not_found");
    assertCode(await start("invalid","single",null,"submit",doc,owner,{mode:"parallel",approvers:[approvers[0],approvers[0]]}),"invalid_workflow");
    assertCode(await start("invalid","single",null,"submit",doc,owner,{...policy("single"),secret:"x"}),"invalid_workflow");
    const list=await query("erp_approval_list_v1",["first","assigned","all",null,2]);
    assert.equal(list.ok,true); assert.equal(list.items.length,2); assert.equal(list.hasMore,true);
    assert.ok(list.nextCursor); assert.ok(!json(list).includes("signaturePng")); assert.ok(!json(list).includes("documentSnapshot"));
    const page2=await query("erp_approval_list_v1",["first","assigned","all",list.nextCursor,50]);
    assert.ok(page2.items.length>0);
    assert.ok(page2.items.every(row=>BigInt(row.id)<BigInt(list.nextCursor)));
    assert.deepEqual((await query("erp_approval_list_v1",["intruder","all","all",null,30])).items,[]);
    const pending=await query("erp_approval_list_v1",[owner,"owned","pending",null,30]);
    assert.deepEqual(pending.items.map(r=>r.subjectKey),["ORD-unsigned"]);
    await db.exec("RESET ROLE");
  } finally { await db.close(); }
});
