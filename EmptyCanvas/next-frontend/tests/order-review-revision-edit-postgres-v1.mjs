import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
const permissionSql=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");

test("returned order grants exactly one atomic owner revision, queues its email and restarts approval",async()=>{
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
    order_receipt jsonb,person_received_by_operations text);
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
  await db.exec(migration);await db.exec(migration);
  const call=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const grants=(id,keys)=>call("erp_replace_member_feature_grants",[id,JSON.stringify(keys.map(key=>({key,allowed:true,scope:"all"}))),true]);
  await grants("owner",["orders.my.view","orders.my.view_details","orders.shopping.view"]);
  await grants("other",["orders.my.view","orders.my.view_details","orders.shopping.view","orders.my.edit","orders.shopping.edit_submit"]);
  await grants("reviewer",["orders.review.view","orders.review.view_details","orders.review.approve","orders.review.bulk_approve"]);
  await grants("admin",["account.view","account.signature_settings_manage"]);
  const action="orders.review.request_products";
  const initial=await call("erp_approval_settings_save_v1",["admin","Admin",action,null,true,"single",JSON.stringify([{memberId:"reviewer",label:"Reviewer"}])]);
  assert.equal(initial.ok,true,JSON.stringify(initial));
  const insert=async(n)=>db.query("INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_id,product_name,quantity_requested,quantity_progress,quantity_remaining) VALUES ($1,'Request Products','owner','Owner','1','Motor',2,2,2),($1,'Request Products','owner','Owner','2','Cable',3,3,3) RETURNING id::text",[n]);
  const ids=(await insert(194)).rows.map(r=>r.id);
  const otherIds=(await insert(195)).rows.map(r=>r.id);
  const access=(actor,selected=ids)=>call("erp_order_revision_access_v1",[actor,selected]);
  const read=(n)=>call("erp_orders_review_sign_v1",[String(n),action,"reviewer","Reviewer","read",null,null,null,null,null,false,true,false]);
  const returnOrder=async(n)=>{const r=await read(n);return call("erp_orders_review_sign_v1",[String(n),action,"reviewer","Reviewer","decide",r.request.id,r.currentRevision,null,"return","Please correct quantity",true,true,false]);};
  assert.equal((await access("owner")).canEdit,false);
  assert.equal((await returnOrder(194)).status,"returned");
  const a=await access("owner");assert.equal(a.canEdit,true,JSON.stringify(a));
  assert.equal((await access("owner",otherIds)).canEdit,false);
  assert.equal((await access("other")).canEdit,false);
  assert.equal((await access("owner",ids.slice(0,1))).canEdit,false);
  assert.equal((await access("owner",[ids[0],otherIds[0]])).canEdit,false);
  const notice=(await db.query("SELECT * FROM erp_order_supervision_notification_events WHERE revision_request_id=$1",[a.requestId])).rows;
  assert.equal(notice.length,1);assert.equal(notice[0].recipient_id,"owner");
  assert.match(notice[0].body,/Please correct quantity/);assert.match(notice[0].url,/request-products\?tab=under-supervision&q=ORD-194$/);
  assert.equal(notice[0].in_app_done,true);assert.equal(notice[0].push_done,true);assert.equal(notice[0].email_done,false);
  await db.query("INSERT INTO erp_approvals_private.notification_outbox VALUES ($1,'owner','outcome','email'),($1,'owner','outcome','in_app')",[a.requestId]);
  assert.deepEqual((await db.query("SELECT channel FROM erp_approvals_private.notification_outbox")).rows,[{channel:"in_app"}]);
  const leased=(await db.query("SELECT * FROM erp_claim_order_supervision_notifications_v464(20)")).rows.find(e=>e.id===notice[0].id);
  assert.equal(await call("erp_order_revision_notice_current_v1",[leased.id,leased.lease_token]),true);
  // Ordinary writers cannot change returned material outside the atomic revision.
  await assert.rejects(db.exec("UPDATE orders SET quantity_requested=999 WHERE order_number=194"),/returned for revision/i);
  const save=(actor,selected,request,revision,changes,removed)=>call("erp_order_revision_submit_v1",[actor,actor,selected,request,revision,JSON.stringify(changes),removed]);
  const changed=[{rowId:ids[0],patch:{quantity_requested:5,reason:"Corrected"}},{rowId:null,patch:{product_id:"3",product_name:"New motor",quantity_requested:1}}];
  assert.equal((await save("other",ids,a.requestId,a.revision,changed,[ids[1]])).ok,false);
  assert.equal((await save("owner",otherIds,a.requestId,a.revision,changed,[ids[1]])).ok,false);
  assert.equal((await save("owner",ids,a.requestId,"stale",changed,[ids[1]])).ok,false);
  assert.equal((await save("owner",ids,a.requestId,a.revision,changed,[])).ok,false);
  // Inject an invalid second patch: even the first valid update rolls back.
  await assert.rejects(save("owner",ids,a.requestId,a.revision,[changed[0],{rowId:ids[1],patch:{team_member_id:"other"}}],[]),/Invalid revision patch/);
  assert.equal((await access("owner")).revision,a.revision);
  assert.equal((await read(194)).request.status,"returned");
  const saved=await save("owner",ids,a.requestId,a.revision,changed,[ids[1]]);
  assert.equal(saved.ok,true,JSON.stringify(saved));assert.equal(saved.orderItems.length,2);
  const after=await read(194);assert.equal(after.request.status,"pending");assert.equal(after.request.cycle,2);assert.equal(after.request.approvedCount,0);
  const active=(await db.query("SELECT id::text,quantity_requested::int,status,sv_approval,team_member_id FROM orders WHERE order_number=194 AND status<>'Archive' ORDER BY id")).rows;
  assert.deepEqual(active.map(x=>x.quantity_requested),[5,1]);assert.ok(active.every(x=>x.status==="Under Supervision"&&x.sv_approval===null&&x.team_member_id==="owner"));
  assert.equal((await access("owner",active.map(x=>x.id))).canEdit,false);
  assert.equal((await save("owner",ids,a.requestId,a.revision,changed,[ids[1]])).ok,false);
  assert.equal(await call("erp_order_revision_notice_current_v1",[leased.id,leased.lease_token]),false);
  assert.equal((await returnOrder(194)).status,"returned");
  const nextIds=active.map(x=>x.id);const second=await access("owner",nextIds);
  assert.equal(second.canEdit,true);assert.notEqual(second.requestId,a.requestId);
  assert.equal((await save("owner",nextIds,a.requestId,a.revision,changed,[ids[1]])).ok,false);
  // A second return has a new one-time capability. Failed custom request
  // insertion rolls back every edit; a valid new catalog request is linked.
  const retained=nextIds.map(rowId=>({rowId,patch:{reason:"Revised again"}}));
  const custom={rowId:null,patch:{product_name:"Custom part",quantity_requested:2},customRequest:{name:"Custom part",quantity:2,unit_price:5}};
  await assert.rejects(save("owner",nextIds,second.requestId,second.revision,[...retained,{...custom,customRequest:{name:"",quantity:2}}],[]));
  assert.equal((await access("owner",nextIds)).revision,second.revision);
  const again=await save("owner",nextIds,second.requestId,second.revision,[...retained,custom],[]);
  assert.equal(again.ok,true);
  const requests=(await db.query("SELECT name,order_number::int,requested_by_id,status FROM public.product_addition_requests")).rows;
  assert.deepEqual(requests,[{name:"Custom part",order_number:194,requested_by_id:"owner",status:"pending"}]);
  assert.equal((await read(194)).request.cycle,3);
  assert.equal((await access("owner",again.orderItems.map(x=>x.orderPageId))).canEdit,false);
  // The owner's permanent grants have not changed.
  assert.equal((await db.query("SELECT count(*)::int AS n FROM erp_member_feature_grants WHERE team_member_id='owner' AND permission_key IN ('orders.my.edit','orders.shopping.edit_submit') AND is_allowed")).rows[0].n,0);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(access("owner",nextIds),/permission denied/i);
  await db.exec("RESET ROLE");
 } finally {await db.close();}
});
