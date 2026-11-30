import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { PGlite }=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const migration=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
const permissions=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");
const key="account.signature_settings_manage";
test("settings SQL: permission enforcement, defaults, history and engine isolation",async()=>{
  const db=new PGlite();
  try{
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
    await assert.rejects(db.exec(migration("2026-11-30-signature-approval-settings-v1.sql")),/Install Signature Foundation/);await db.exec("ROLLBACK");
    await db.exec(permissions);
    await db.exec(migration("2026-11-30-signature-foundation-v1.sql"));
    await db.exec(migration("2026-11-30-approval-engine-v1.sql"));
    const sql=migration("2026-11-30-signature-approval-settings-v1.sql");
    await db.exec(sql);await db.exec(sql);
    const query=async(name,args)=>(await db.query("SELECT public."+name+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
    const list=actor=>query("erp_approval_settings_list_v1",[actor]);
    const action="orders.review.request_products";
    const approvers=[{memberId:"first",label:"First"},{memberId:"second",label:"Second"}];
    const save=(actor,revision,required=true,mode="sequential",people=approvers,actionKey=action)=>query("erp_approval_settings_save_v1",[actor,"Manager",actionKey,revision,required,mode,JSON.stringify(people)]);
    const grant=(id,enabled=true,scope="all",view=true)=>db.query("SELECT * FROM public.erp_replace_member_feature_grants($1,$2,$3)",[id,JSON.stringify([{key,allowed:true,scope},{key:"account.view",allowed:view,scope:"all"}]),enabled]);
    await grant("manager");await grant("legacy",false);await grant("own",true,"own");await grant("viewDenied",true,"all",false);
    await db.exec("SET ROLE anon");await assert.rejects(list("manager"),/permission denied/);await db.exec("RESET ROLE; SET ROLE authenticated");
    await assert.rejects(save("manager",null),/permission denied/);await db.exec("RESET ROLE; SET ROLE service_role");
    await assert.rejects(db.query("SELECT * FROM erp_approvals_private.settings_revisions"),/permission denied/);
    for (const member of ["unknown","legacy","own","viewDenied"]){
      assert.deepEqual(await list(member),{ok:false,code:"forbidden"});
      assert.deepEqual(await save(member,null),{ok:false,code:"forbidden"});
    }
    const initial=await list("manager");assert.equal(initial.rules.length,9);assert.ok(initial.rules.every(r=>r.requireSignature===false&&r.revision===null&&r.history.length===0));
    assert.deepEqual(await save("manager",null,true,"sequential",[]),{ok:false,code:"invalid_policy"});
    assert.deepEqual(await save("manager",null,true,"invalid"),{ok:false,code:"invalid_policy"});
    assert.deepEqual(await save("manager",null,true,"parallel",[approvers[0],approvers[0]]),{ok:false,code:"invalid_policy"});
    assert.deepEqual(await save("manager",null,true,"parallel",approvers,"unsupported.action"),{ok:false,code:"unknown_action"});
    assert.deepEqual(await save("manager",null,true,"parallel",[{...approvers[0],extra:"private"}]),{ok:false,code:"invalid_policy"});
    const first=await save("manager",null);assert.equal(first.ok,true);assert.ok(first.changed);
    assert.equal(first.rule.mode,"sequential");assert.equal(first.rule.approvers[1].memberId,"second");
    assert.deepEqual(await save("manager",null),{ok:false,code:"revision_changed"});
    assert.equal((await save("manager",first.rule.revision)).changed,false);
    const parallel=await save("manager",first.rule.revision,true,"parallel",[...approvers].reverse());
    assert.ok(parallel.changed);assert.equal(parallel.rule.approvers[0].memberId,"second");
    const disabled=await save("manager",parallel.rule.revision,false,"parallel",[...approvers].reverse());assert.ok(disabled.changed);
    const after=await list("manager");const actual=after.rules.find(r=>r.actionKey===action);
    assert.equal(actual.requireSignature,false);assert.equal(actual.history.length,3);
    assert.equal(actual.history[2].revision,first.rule.revision);
    assert.equal(actual.history[2].mode,"sequential");assert.equal(actual.history[2].approvers[0].memberId,"first");
    await db.exec("RESET ROLE");await db.exec(sql);assert.equal((await list("manager")).rules.find(r=>r.actionKey===action).revision,disabled.rule.revision);
    const engineCount=(await db.query("SELECT count(*)::int AS total FROM erp_approvals_private.requests")).rows[0].total;
    assert.equal(engineCount,0);
    const current=(await db.query("SELECT erp_approvals_private.settings_current_v1($1) AS rule",[action])).rows[0].rule;
    assert.equal(current.requireSignature,false);assert.equal(current.revision,disabled.rule.revision);
    await grant("manager",false);
    assert.deepEqual(await save("manager",disabled.rule.revision),{ok:false,code:"forbidden"});
  }finally{await db.close();}
});
