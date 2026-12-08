import test from "node:test";
import assert from "node:assert/strict";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
import {readFileSync} from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
const permissionSql=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");

test("Withdrawal and Maintenance require a verified first decision, return to owner, and retain exact signed certificates",async()=>{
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
   INSERT INTO team_members(id,name,email) VALUES('owner','Owner','owner@example.test'),('reviewer','Reviewer','reviewer@example.test'),('other','Other','other@example.test'),('admin','Admin','admin@example.test');
   INSERT INTO team_member_sv_schools VALUES('reviewer','owner');`);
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
  const ids=[await insert(195,"Withdraw Products"),await insert(196,"Request Maintenance")];
  await insert(197,"Withdraw Products","In progress","Approved");
  await insert(198,"Request Products");
  await db.exec(sql("2026-11-30-orders-review-pdf-signatures-v1.sql"));
  const added=sql("2026-12-08-required-withdrawal-maintenance-review-v1.sql");
  await db.exec(added);await db.exec(added);
  await db.exec("INSERT INTO team_member_sv_schools VALUES ('other','owner')");
  await grants("other",["orders.review.view","orders.review.view_details","orders.review.approve","orders.review.bulk_approve"]);
  const state=async n=>(await db.query("SELECT status,sv_approval,quantity_requested::int FROM orders WHERE order_number=$1",[n])).rows[0];
  const run=(n,key,opts={})=>call("erp_orders_review_required_sign_v1",[String(n),key,opts.actor??"reviewer","Reviewer",opts.op??"read",opts.id??null,opts.rev??null,opts.sig??null,opts.decision??null,opts.reason??null,opts.confirmed??false,opts.allow??true,false]);
  const decide=(n,key,p,opts={})=>run(n,key,{op:"decide",id:p.request.id,rev:p.request.documentRevision,sig:p.signatureVersion,decision:"approve",confirmed:true,...opts});
  const imagePixels=Buffer.alloc(SIGNATURE_PIXELS);
  for(let x=50;x<400;x++) {const y=85+Math.floor(Math.sin(x/16)*18);for(let w=0;w<4;w++)imagePixels[(y+w)*SIGNATURE_WIDTH+x]=255;}
  const ink=encodeSignaturePng(imagePixels.toString("base64"));
  const signature=await call("erp_signature_save_v1",["reviewer",null,ink.png,ink.digest,"draw"]);
  assert.equal(signature.ok??true,true);
  const savedSignature=await run(195,withdraw);
  assert(savedSignature.signatureVersion);
  assert.equal((await run(195,withdraw,{allow:false})).restricted,true);
  assert.equal((await run(195,maintain)).historical,true);
  assert.equal((await run(198,products)).code,"invalid_request");
  assert.equal((await run(197,withdraw)).historical,true);
  assert.deepEqual(await state(197),{status:"In progress",sv_approval:"Approved",quantity_requested:-2});
  assert.equal((await db.query("SELECT count(*)::int AS n FROM erp_approvals_private.requests")).rows[0].n,0);
  await assert.rejects(db.exec("UPDATE orders SET sv_approval='Approved',status='In progress' WHERE order_number=195"),/Use Confirm/);
  await assert.rejects(db.exec("UPDATE orders SET operations_approval='Approved' WHERE order_number=196"),/Use Confirm/);
  await assert.rejects(db.exec("UPDATE orders SET status='Shipped',quantity_received_by_operations=1 WHERE order_number=196"),/Use Confirm/);
  await db.exec("UPDATE orders SET quantity_edited_by_supervisor=-1 WHERE order_number=195");
  assert.equal((await decide(195,withdraw,savedSignature)).code,"revision_changed");
  for (const [index,action] of [withdraw,maintain].entries()) {
   const n=195+index,id=ids[index], expected=index===0?-2:1;
   const preview=await run(n,action);
   assert.equal(preview.canAct,true);
   assert.equal(preview.request.id,null);
   assert.equal((await decide(n,action,preview,{confirmed:false})).code,"confirmation_required");
   assert.equal((await decide(n,action,preview,{sig:null})).code,"signature_changed");
   assert.equal((await decide(n,action,preview,{decision:"return",sig:null,reason:"  "})).code,"reason_required");
   assert.deepEqual(await state(n),{status:"Under Supervision",sv_approval:null,quantity_requested:expected});
   assert.equal((await db.query("SELECT count(*)::int AS n FROM erp_approvals_private.requests WHERE subject_key=$1",["order:"+n])).rows[0].n,0);
   assert.equal((await decide(n,action,preview,{decision:"return",sig:null,reason:"Please revise this order"})).status,"returned");
   assert.equal((await run(n,action)).request.status,"returned");
   assert.deepEqual(await state(n),{status:"Under Supervision",sv_approval:null,quantity_requested:expected});
   const access=await call("erp_order_revision_access_v1",["owner",[id]]);
   assert.equal(access.canEdit,true);
   assert.equal((await call("erp_order_revision_access_v1",["other",[id]])).canEdit,false);
   const notice=(await db.query("SELECT recipient_id,body,url FROM erp_order_supervision_notification_events WHERE revision_request_id=$1",[access.requestId])).rows;
   assert.equal(notice.length,1);assert.equal(notice[0].recipient_id,"owner");assert.match(notice[0].body,/Please revise this order/);
   assert.match(notice[0].url,index===0?/withdraw-products/:/request-maintenance/);
   const saved=await call("erp_order_revision_submit_v1",["owner","Owner",[id],access.requestId,access.revision,
     JSON.stringify([{rowId:id,patch:{reason:"Corrected order",quantity_requested:expected}}]),[]]);
   assert.equal(saved.ok,true,JSON.stringify(saved));
   const again=await run(n,action);
   assert.equal(again.request.cycle,2);
   assert.equal(again.request.approvedCount,0);
   assert.equal((await decide(n,action,again)).status,"approved");
   assert.deepEqual(await state(n),{status:"In progress",sv_approval:"Approved",quantity_requested:expected});
   if(index===1){
     // Operations can set a visit note and a logged serial without altering signed fields.
     await db.exec(`UPDATE orders SET maintenance_visit_issue='Visit clarification',spare_parts_replaced='{"logs":[{"serialNumber":"TECH-55"}]}',status='Shipped' WHERE order_number=196`);
   }
   const rows=(await db.query("SELECT to_jsonb(o) AS data FROM orders o WHERE order_number=$1",[n])).rows.map(r=>r.data);
   const certificate=await call("erp_order_review_pdf_certificate_v1",[String(n),"owner",action,JSON.stringify(rows),"operations","reviewer"]);
   assert.equal(certificate.signatures.length,1);
   assert.equal(certificate.signatures[0].name,"Reviewer");
   assert.notEqual((await decide(n,action,preview)).ok,true);
  }
  await insert(200,"Withdraw Products");
  const fresh=await run(200,withdraw);
  assert.equal((await decide(200,withdraw,fresh)).status,"approved");
  assert.equal((await state(200)).sv_approval,"Approved");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM erp_approvals_private.requests WHERE subject_key='order:200'")).rows[0].n,1);
  await db.exec("UPDATE orders SET sv_approval='Approved',status='In progress' WHERE order_number=198");
  assert.equal((await state(198)).sv_approval,"Approved");
  // Saved optional/disabled roster is honored instead of silently broadening it.
  const policy=await call("erp_approval_settings_save_v1",["admin","Admin",withdraw,null,false,"sequential",
    JSON.stringify([{memberId:"other",label:"Other"},{memberId:"reviewer",label:"Reviewer"}])]);
  assert.equal(policy.ok,true,JSON.stringify(policy));
  await insert(199,"Withdraw Products");
  assert.equal((await run(199,withdraw)).restricted,true);
  const first=await run(199,withdraw,{actor:"other"});
  assert.equal(first.canAct,true);
  assert.equal(first.signatureVersion,null);
  assert.equal((await decide(199,withdraw,first,{actor:"other",sig:"1"})).code,"signature_required");
  assert.equal((await decide(199,withdraw,first,{actor:"other",decision:"return",sig:null,reason:"Revise"})).status,"returned");
  await db.exec("SET ROLE anon");
  await assert.rejects(run(195,withdraw),/permission denied/);
  await db.exec("RESET ROLE");
 } finally {await db.close();}
});
