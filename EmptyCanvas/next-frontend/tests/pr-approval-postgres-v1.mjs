import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/2026-11-30-"+name+"-v1.sql",import.meta.url),"utf8");
const permissions=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");
const prStorage=readFileSync(new URL("../PURCHASE_REQUISITION_SAVE_v255.sql",import.meta.url),"utf8");
test("PR pilot: default off, explicit page access, locked saved revision, ordered signatures, history, legacy isolation",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE public.team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
   CREATE TABLE public.team_member_sv_schools(team_member_id text,visible_team_member_id text);
   CREATE TABLE public.orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,
    order_type text,team_member_id text,team_member_name text,product_id text,product_name text,
    unit_price numeric,quantity_requested numeric,quantity_edited_by_supervisor numeric,
    quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric DEFAULT 0,
    status text DEFAULT 'Under Supervision',sv_approval text,rejected_reason text,
    issue_description text,reason text,order_receipt jsonb,person_received_by_operations text);
   CREATE TABLE public.app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,
    route_path text,module_name text,sort_order int,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
   CREATE TABLE public.team_member_page_access(team_member_id text,page_id bigint,access_level text,is_enabled boolean,PRIMARY KEY(team_member_id,page_id));
   INSERT INTO team_members(id,name) VALUES('owner','Owner'),('first','First'),('second','Second'),('other','Other'),('admin','Admin');
   INSERT INTO orders(order_number,order_type,team_member_id,product_name,quantity_requested,sv_approval,status) VALUES
     (1,'Request Products','owner','Motor',2,'Approved','In progress'),
     (2,'Request Products','owner','Cable',3,'Approved','In progress');`);
  await db.exec(permissions);
  for(const file of ["signature-foundation","approval-engine","signature-approval-settings","orders-review-sign-approve","orders-review-pdf-signatures","approval-page-access"])await db.exec(sql(file));
  await db.exec(prStorage);
  await db.exec(`INSERT INTO erp_purchase_requisitions(order_key,order_numbers,form_data) VALUES
    ('ORD-1',ARRAY[1::bigint],'{"prNumber":"PR-101","items":[{"sourceRowId":"1","description":"Motor","quantity":"2"}],"notes":"original"}'),
    ('ORD-2',ARRAY[2::bigint],'{"prNumber":"PR-102","items":[{"sourceRowId":"2","description":"Cable","quantity":"3"}]}');`);
  const oldOrders=(await db.query("SELECT * FROM orders ORDER BY id")).rows;
  const oldPr=(await db.query("SELECT * FROM erp_purchase_requisitions ORDER BY id")).rows;
  const calls=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const grant=async(id,keys,scope="all")=>db.query("SELECT * FROM public.erp_replace_member_feature_grants($1,$2,true)",[id,JSON.stringify(keys.map(key=>({key,allowed:true,scope})))]);
  const features=["orders.operations.view","orders.operations.export"];
  for(const member of ["owner","first","second","other","admin"])await grant(member,features);
  await grant("admin",[...features,"account.view","account.signature_settings_manage"]);
  const migration=sql("pr-approval-pilot");
  await db.exec(migration);await db.exec(migration);
  assert.deepEqual((await db.query("SELECT * FROM orders ORDER BY id")).rows,oldOrders);
  assert.deepEqual((await db.query("SELECT * FROM erp_purchase_requisitions ORDER BY id")).rows,oldPr);
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_approvals_private.requests")).rows[0].n,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM team_member_page_access")).rows[0].n,0);
  const access=id=>calls("erp_pr_approval_access_v1",[id]);
  const enable=(member,level="edit")=>db.query("INSERT INTO team_member_page_access SELECT $1,id,$2,true FROM app_pages WHERE page_key='pr-electronic-approval' ON CONFLICT(team_member_id,page_id) DO UPDATE SET access_level=excluded.access_level,is_enabled=true",[member,level]);
  const adapter=(n,actor,op="read",req=null,rev=null,sig=null,decision=null,reason=null,confirmed=false)=>calls("erp_pr_approval_v1",[String(n),actor,actor,op,req,rev,sig,decision,reason,confirmed]);
  const read=(actor="owner",n=1)=>adapter(n,actor);
  const submit=(state,actor="owner",n=1)=>adapter(n,actor,"submit",state.request?.id??null,state.currentRevision,null,null,null,true);
  const decide=(state,actor,decision="approve",reason=null,confirmed=true,n=1)=>adapter(n,actor,"decide",state.request.id,state.currentRevision,decision==="approve"?state.signatureVersion:null,decision,reason,confirmed);
  for(const member of ["owner","first","second","other","admin"])assert.equal(await access(member),false);
  await enable("owner");await enable("first");await enable("second","view");
  assert.equal(await access("owner"),true);assert.equal(await access("admin"),false);
  let state=await read();assert.equal(state.ok,true);assert.equal(state.canSubmit,false);assert.equal(state.ruleEnabled,false);
  assert.equal((await submit(state)).ok,false);
  const action="orders.operations.purchase_requisition";
  const people=[{memberId:"first",label:"First"},{memberId:"second",label:"Second"}];
  let config=await calls("erp_approval_settings_save_v1",["admin","Admin",action,null,true,"sequential",JSON.stringify(people)]);
  assert.equal(config.ok,true,JSON.stringify(config));
  state=await read();assert.equal(state.canSubmit,true);
  assert.equal((await submit(state)).code,"approver_access_required");
  await enable("second");
  assert.equal((await submit(state)).ok,true);
  let first=await read("first"),second=await read("second");assert.equal(first.canAct,true);assert.equal(second.canAct,false);
  assert.equal((await read("other")).ok,false);assert.equal((await read("admin")).ok,false);
  // Rule being enabled does not auto-enroll any other saved or future PR.
  assert.equal((await read("owner",2)).request,null);
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_approvals_private.requests")).rows[0].n,1);
  const pixel=Buffer.alloc(SIGNATURE_PIXELS);
  for(let x=40;x<400;x++){const y=75+Math.floor(Math.sin(x/15)*20);for(let i=0;i<4;i++)pixel[(y+i)*SIGNATURE_WIDTH+x]=255;}
  const image=encodeSignaturePng(pixel.toString("base64"));
  for(const member of ["first","second"])assert.equal((await calls("erp_signature_save_v1",[member,null,image.png,image.digest,"draw"])).ok??true,true);
  first=await read("first");second=await read("second");
  assert.equal((await decide(second,"second")).ok,false);
  assert.equal((await decide(first,"first","approve",null,false)).code,"confirmation_required");
  assert.equal((await decide(first,"first")).ok,true);
  second=await read("second");assert.equal(second.canAct,true);
  assert.equal((await decide(second,"second")).ok,true);
  const approved=await read();assert.equal(approved.request.verifiedCurrentApproval,true);
  const cert=await adapter(1,"owner","certificate",null,approved.currentRevision);
  assert.equal(cert.ok,true,JSON.stringify(cert));assert.equal(cert.certificate.signatures.length,2);
  assert.equal(cert.certificate.signatures[0].digest,image.digest);
  assert.equal((await adapter(1,"other","certificate",null,approved.currentRevision)).ok,false);
  assert.equal((await adapter(1,"first","center",approved.request.id)).ok,true);
  assert.equal((await adapter(2,"first","center",approved.request.id)).ok,false);
  assert.deepEqual((await db.query("SELECT * FROM orders ORDER BY id")).rows,oldOrders);
  // Edit the saved PR, so neither signing nor certifying the earlier revision is possible.
  await db.exec("UPDATE erp_purchase_requisitions SET form_data=jsonb_set(form_data,'{notes}','\"changed\"') WHERE order_key='ORD-1'");
  state=await read();assert.equal(state.request.effectiveStatus,"reapproval_required");assert.equal(state.canSubmit,true);
  assert.equal((await adapter(1,"first","center",approved.request.id)).stale,true);
  assert.equal((await adapter(1,"owner","certificate",null,approved.currentRevision)).ok,false);
  assert.equal((await submit(approved)).ok,false);
  assert.equal((await submit(state)).ok,true);
  state=await read("first");assert.equal(state.request.cycle,2);assert.equal(state.request.approvedCount,0);
  assert.equal((await decide(state,"first","return","Correct the PR")).ok,true);
  state=await read();assert.equal(state.request.status,"returned");assert.equal((await submit(state)).ok,true);
  first=await read("first");assert.equal(first.request.cycle,3);
  // Source order material change invalidates a pending approval even when PR data is unchanged.
  await db.exec("UPDATE orders SET quantity_requested=10 WHERE order_number=1");
  assert.equal((await decide(first,"first")).ok,false);
  state=await read();assert.equal(state.request.effectiveStatus,"reapproval_required");
  await db.exec("UPDATE team_member_page_access SET is_enabled=false WHERE team_member_id='first'");
  assert.equal(await access("first"),false);assert.equal((await read("first")).ok,false);
  await db.exec(migration);assert.equal(await access("owner"),true);assert.equal(await access("first"),false);
  await grant("owner",features,"own");assert.equal(await access("owner"),false);
  await db.exec("SET ROLE authenticated");await assert.rejects(access("other"),/permission denied/);
  await db.exec("RESET ROLE;SET ROLE anon");await assert.rejects(access("other"),/permission denied/);
 }finally{await db.close();}
});
