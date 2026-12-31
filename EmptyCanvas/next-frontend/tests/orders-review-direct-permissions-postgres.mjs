import test from "node:test";
import assert from "node:assert/strict";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
import {readFileSync} from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
const permissionSql=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");

test("Orders Review accepts current permissions and owner scope, preserves previous signatures and blocks stale decisions",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE public.team_members(id text PRIMARY KEY,name text,email text,is_active boolean DEFAULT true);
   CREATE TABLE public.team_member_sv_schools(team_member_id text,visible_team_member_id text);
   CREATE TABLE public.orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,
    order_type text,team_member_id text,team_member_name text,product_id text,product_name text,product_url text,
    product_tag text,kit_tag text,unit_price numeric,quantity_requested numeric,quantity_edited_by_supervisor numeric,
    quantity_progress numeric,quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric DEFAULT 0,
    status text DEFAULT 'Under Supervision',sv_approval text,rejected_reason text,supervisor text,
    issue_description text,reason text,priority_level text,requested_delivery_date date,notion_created_time timestamptz DEFAULT now(),
    order_receipt jsonb,person_received_by_operations text,serial_number text,spare_parts_replaced text,actual_issue_description text,
    operations_approval text);
   INSERT INTO team_members(id,name,email) VALUES('owner','Owner','owner@example.test'),('reviewer','Reviewer','reviewer@example.test'),('other','Other','other@example.test'),('readonly','Read Only','readonly@example.test'),('admin','Admin','admin@example.test');
   INSERT INTO team_member_sv_schools VALUES('reviewer','owner'),('readonly','owner');`);
  await db.exec(permissionSql);
  for(const file of ["signature-foundation","approval-engine","signature-approval-settings"])await db.exec(sql("2026-11-30-"+file+"-v1.sql"));
  await db.exec(sql("2026-11-30-orders-review-sign-approve-v1.sql"));
  await db.exec(sql("2026-11-04-product-addition-requests-v308.sql"));
  await db.exec(sql("2026-11-18-order-supervision-notifications-v464.sql"));
  // Minimal optional generic outbox: duplicate outcome email must be suppressed,
  // while another channel remains available.
  await db.exec("CREATE TABLE erp_approvals_private.notification_outbox (request_id bigint,recipient_id text,kind text,channel text)");
  const migration=sql("2026-12-03-order-review-revision-edit-v1.sql");
  await db.exec(migration);
  const call=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const grants=(id,keys)=>call("erp_replace_member_feature_grants",[id,JSON.stringify(keys.map(key=>({key,allowed:true,scope:"all"}))),true]);
  await grants("owner",["orders.my.view","orders.my.view_details","orders.shopping.view"]);
  await grants("other",["orders.my.view","orders.my.view_details","orders.shopping.view","orders.my.edit","orders.shopping.edit_submit"]);
  await grants("reviewer",["orders.review.view","orders.review.view_details","orders.review.approve","orders.review.bulk_approve"]);
  await grants("admin",["account.view","account.signature_settings_manage"]);
  const withdraw="orders.review.withdraw_products", maintain="orders.review.request_maintenance", products="orders.review.request_products";
  const insert=async(n,type,status="Under Supervision",approval=null)=> (await db.query(
    `INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_id,product_name,
      quantity_requested,quantity_progress,quantity_remaining,status,sv_approval,issue_description)
      VALUES ($1,$2,'owner','Owner','1','Fixture',${type==="Withdraw Products"?-2:1},${type==="Withdraw Products"?-2:1},
      ${type==="Withdraw Products"?-2:1},$3,$4,'Initial fault') RETURNING id::text`,[n,type,status,approval])).rows[0].id;

  const call2=call;
  // Old policy: reviewer is NOT on the configured signed roster.
  const oldPolicy=await call2("erp_approval_settings_save_v1",["admin","Admin",products,null,true,"parallel",
    JSON.stringify([{memberId:"other",label:"Other"},{memberId:"admin",label:"Admin"}])]);
  assert.equal(oldPolicy.ok,true);
  await insert(221,"Request Products");
  await insert(222,"Request Products");
  await insert(223,"Request Products","In progress","Approved");
  const oldRequest=(await db.query("SELECT id::text FROM erp_approvals_private.requests WHERE subject_key='order:221'")).rows[0].id;
  // Save a genuine partial signature from the former roster, then preserve it.
  const imagePixels=Buffer.alloc(SIGNATURE_PIXELS);
  for(let x=50;x<400;x++) {const y=85+Math.floor(Math.sin(x/16)*18);for(let w=0;w<4;w++)imagePixels[(y+w)*SIGNATURE_WIDTH+x]=255;}
  const ink=encodeSignaturePng(imagePixels.toString("base64"));
  await call2("erp_signature_save_v1",["other",null,ink.png,ink.digest,"draw"]);
  const oldRevision=(await db.query("SELECT document_revision,document_snapshot FROM erp_approvals_private.requests WHERE id=$1",[oldRequest])).rows[0];
  const otherSig=(await db.query("SELECT id::text FROM erp_signatures_private.versions WHERE member_id='other'")).rows[0].id;
  const partial=await call2("erp_approval_decide_v1",[oldRequest,products,"order:221","other","Other","approve",null,true,oldRevision.document_revision,otherSig,"owner",JSON.stringify(oldRevision.document_snapshot)]);
  assert.equal(partial.request.status,"pending");
  const required=sql("2026-12-08-required-withdrawal-maintenance-review-v1.sql");
  await db.exec(required);
  await db.exec(sql("2026-11-30-orders-review-pdf-signatures-v1.sql"));
  const direct=sql("2026-12-31-orders-review-direct-permissions-v1.sql");
  await db.exec(direct);await db.exec(direct);
  // Only the single explicit approve grant, not bulk.
  await grants("reviewer",["orders.review.view","orders.review.view_details","orders.review.approve"]);
  await grants("readonly",["orders.review.view","orders.review.view_details"]);
  await grants("other",["orders.review.view","orders.review.view_details","orders.review.approve"]);
  const state=async n=>(await db.query("SELECT status,sv_approval FROM orders WHERE order_number=$1",[n])).rows[0];
  const run=(n,key,opts={})=>call2("erp_orders_review_direct_sign_v1",[String(n),key,opts.actor??"reviewer","Reviewer",opts.op??"read",
    opts.id??null,opts.rev??null,opts.sig??null,opts.decision??null,opts.reason??null,opts.confirmed??false,opts.allow??true,false]);
  const decide=(n,key,p,opts={})=>run(n,key,{op:"decide",id:p.request.id,rev:p.request.documentRevision,sig:p.signatureVersion,decision:"approve",confirmed:true,...opts});
  const count=async n=>(await db.query("SELECT count(*)::int AS n FROM erp_approvals_private.requests WHERE subject_key=$1",["order:"+n])).rows[0].n;
  assert.equal((await run(221,products,{actor:"readonly"})).restricted,true);
  assert.equal((await run(221,products,{actor:"other"})).restricted,true);
  assert.equal((await run(221,products,{allow:false})).restricted,true);
  const noSignature=await run(221,products);assert.equal(noSignature.canAct,true);assert.equal(noSignature.signatureVersion,null);
  assert.equal((await decide(221,products,noSignature,{sig:"1"})).code,"signature_required");
  assert.equal(await count(221),1);
  await call2("erp_signature_save_v1",["reviewer",null,ink.png,ink.digest,"draw"]);
  const preview=await run(221,products);
  assert.equal(preview.canAct,true);assert.equal(preview.request.id,oldRequest);assert.equal(preview.request.requiredCount,1);
  assert.equal(await count(221),1,"GET must not mutate or reassign");
  assert.equal((await decide(221,products,preview,{actor:"readonly"})).ok,false);
  assert.equal((await decide(221,products,preview,{actor:"other"})).ok,false);
  assert.equal((await decide(221,products,preview,{confirmed:false})).code,"confirmation_required");
  assert.equal((await decide(221,products,preview,{sig:"999999"})).code,"signature_changed");
  assert.equal(await count(221),1);
  await db.exec("DELETE FROM team_member_sv_schools WHERE team_member_id='reviewer'");
  assert.equal((await decide(221,products,preview)).ok,false);
  await db.exec("INSERT INTO team_member_sv_schools VALUES('reviewer','owner')");
  await grants("reviewer",["orders.review.view","orders.review.view_details"]);
  assert.equal((await decide(221,products,preview)).ok,false);
  await grants("reviewer",["orders.review.view","orders.review.view_details","orders.review.approve"]);
  await db.exec("UPDATE team_members SET is_active=false WHERE id='reviewer'");
  assert.equal((await decide(221,products,preview)).ok,false);
  await db.exec("UPDATE team_members SET is_active=true WHERE id='reviewer'");
  await db.exec("UPDATE orders SET quantity_edited_by_supervisor=3 WHERE order_number=221");
  assert.equal((await decide(221,products,preview)).code,"revision_changed");
  const fresh=await run(221,products);
  assert.equal((await decide(221,products,fresh)).status,"approved");
  assert.deepEqual(await state(221),{status:"In progress",sv_approval:"Approved"});
  const previous=(await db.query("SELECT superseded_at FROM erp_approvals_private.requests WHERE id=$1",[oldRequest])).rows[0];assert(previous.superseded_at);
  const saved=(await db.query("SELECT actor_member_id,signature_version_id::text FROM erp_approvals_private.decisions WHERE request_id=$1",[oldRequest])).rows;
  assert.deepEqual(saved,[{actor_member_id:"other",signature_version_id:otherSig}]);
  const rows=(await db.query("SELECT to_jsonb(o) AS data FROM orders o WHERE order_number=221")).rows.map(r=>r.data);
  const cert=await call2("erp_order_review_pdf_certificate_v1",["221","owner",products,JSON.stringify(rows),"operations","reviewer"]);
  assert.equal(cert.signatures.length,1);assert.equal(cert.signatures[0].name,"Reviewer");
  assert.equal((await decide(221,products,fresh)).ok,false);
  await assert.rejects(db.exec("UPDATE orders SET sv_approval='Approved',status='In progress' WHERE order_number=222"),/Use Confirm|Complete Sign/);
  assert.deepEqual(await state(223),{status:"In progress",sv_approval:"Approved"});
  // The new create flow doesn't consult any old roster. No cycle until Confirm.
  for(const [n,type,key] of [[224,"Request Products",products],[225,"Withdraw Products",withdraw],[226,"Request Maintenance",maintain]]) {
    await insert(n,type);assert.equal(await count(n),0);
    const p=await run(n,key);assert.equal(p.canAct,true);assert.equal(p.request.id,null);
    await assert.rejects(db.exec("UPDATE orders SET sv_approval='Approved',status='In progress' WHERE order_number="+n),/Use Confirm/);
    assert.equal((await decide(n,key,p)).status,"approved");assert.equal(await count(n),1);
  }
  await insert(227,"Request Products");
  const ret=await run(227,products);
  assert.equal((await decide(227,products,ret,{decision:"return",sig:null,reason:"Revise"})).status,"returned");
  assert.equal((await run(227,products)).request.status,"returned");
  const returned=(await call2("erp_order_revision_access_v1",["owner",[(await db.query("SELECT id::text FROM orders WHERE order_number=227")).rows[0].id]]));
  assert.equal(returned.canEdit,true);
  const returnedLine=(await db.query("SELECT id::text FROM orders WHERE order_number=227")).rows[0].id;
  const revised=await call2("erp_order_revision_submit_v1",["owner","Owner",[returnedLine],returned.requestId,returned.revision,
    JSON.stringify([{rowId:returnedLine,patch:{reason:"Corrected",quantity_requested:1}}]),[]]);
  assert.equal(revised.ok,true,JSON.stringify(revised));
  await db.exec("INSERT INTO team_member_sv_schools VALUES('other','owner')");
  const newReviewer=await run(227,products,{actor:"other"});
  assert.equal(newReviewer.canAct,true);
  assert.equal((await decide(227,products,newReviewer,{actor:"other"})).status,"approved");
  assert.equal((await state(227)).sv_approval,"Approved");
  await insert(229,"Request Products");
  const contenderA=await run(229,products),contenderB=await run(229,products,{actor:"other"});
  assert.equal((await decide(229,products,contenderB,{actor:"other"})).status,"approved");
  assert.equal((await decide(229,products,contenderA)).ok,false);
  assert.equal(await count(229),1);
  await insert(228,"Request Products");
  const reject=await run(228,products);
  assert.equal((await decide(228,products,reject,{decision:"reject",sig:null,reason:"Missing specifications"})).status,"rejected");
  assert.equal((await state(228)).sv_approval,"Rejected");
  await db.exec("SET ROLE anon");await assert.rejects(run(222,products),/permission denied/);await db.exec("RESET ROLE");
 } finally {await db.close();}
});
