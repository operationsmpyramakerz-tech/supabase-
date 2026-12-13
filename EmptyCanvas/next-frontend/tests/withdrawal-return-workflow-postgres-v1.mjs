import test from "node:test";
import assert from "node:assert/strict";
import { encodeSignaturePng, SIGNATURE_WIDTH, SIGNATURE_PIXELS } from "../lib/signature-image-policy.mjs";
import { readFileSync } from "node:fs";
const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const sql = name => readFileSync(new URL("../sql/"+name+".sql", import.meta.url),"utf8");
test("Withdrawal: split receipt, owner-only atomic debit, Warehouse match and separate closing receipt", async () => {
 const db=new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true,school text);
   CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
   CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
   CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,order_type text,team_member_id text,team_member_name text,
    product_name text,product_url text,unit_price numeric,quantity_requested numeric,quantity_progress numeric,quantity_edited_by_supervisor numeric,
    quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric,status text,sv_approval text,operations_approval text,rejected_reason text,
    issue_description text,order_receipt jsonb,maintenance_receipt jsonb,person_received_by_operations text,receipt_number text);
   CREATE TABLE stocktaking(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,source_order_id bigint,source_order_number bigint,
     product_name text NOT NULL,tag text,owner_a_done numeric,owner_b_done numeric);
   INSERT INTO team_members VALUES ('accounts','Accountant',true,NULL),('warehouse','Storekeeper',true,NULL),
    ('viewer','Viewer',true,NULL),('operator','Operations',true,'Owner B'),('owner','Owner',true,'Owner A');
   INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,quantity_requested,quantity_progress,quantity_remaining,status,sv_approval)
    VALUES(143,'Withdraw Products','owner','Owner','Motor',-10,-10,-10,'In progress','Approved'),
    (143,'Withdraw Products','owner','Owner','Cable',-2,-2,-2,'In progress','Approved'),
    (143,'Withdraw Products','owner','Owner','Rejected',-1,-1,-1,'In progress','Rejected'),
    (144,'Request Products','owner','Owner','Purchase',5,5,5,'In progress','Approved'),
    (145,'Withdraw Products','owner','Owner','In supervision',-2,-2,-2,'Under Supervision','Not started'),
    (146,'Withdraw Products','owner','Owner','Legacy',-3,-3,0,'Arrived','Approved'),
    (148,'Request Products','owner','Owner','Historical request',4,4,0,'Arrived','Approved'),
    (149,'Withdraw Products','owner','Owner','Ready using older process',-2,-2,-2,'Preparing','Approved');
   INSERT INTO stocktaking(source_order_id,source_order_number,product_name,owner_a_done,owner_b_done) VALUES(6,146,'Legacy',-3,NULL);
  `);
  for (const name of ["2026-12-01-order-accounts-warehouse-handoff-v1","2026-12-01-order-handoff-delivered-history-v2",
    "2026-12-02-order-handoff-exact-read-v1","2026-12-02-order-handoff-list-pagination-v2",
    "2026-12-03-order-handoff-legacy-owner-v1","2026-12-03-warehouse-partial-preparation-v1"]) await db.exec(sql(name));
  await db.exec(`INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
   INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';
   INSERT INTO team_member_page_access SELECT 'viewer',id,true,'view' FROM app_pages WHERE page_key='warehouse-orders';`);
  const original=(await db.query("SELECT * FROM orders ORDER BY id")).rows;
  const m=sql("2026-12-08-withdrawal-return-workflow-v1");
  await db.exec(m); await db.exec(m);
  assert.deepEqual((await db.query("SELECT * FROM orders ORDER BY id")).rows,original);
  await db.exec(`INSERT INTO erp_order_handoff_private.handoffs(order_number,document,accounts_by,accounts_name,warehouse_by,warehouse_name,warehouse_at)
     VALUES ('149',erp_order_handoff_private.source('149')->'document','accounts','Accountant','warehouse','Storekeeper',now());`);
  const split = sql("2026-12-13-warehouse-order-page-split-v1");
  await db.exec(split); await db.exec(split);
  assert.deepEqual((await db.query("SELECT * FROM orders ORDER BY id")).rows,original);
  const call=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") result",args)).rows[0].result;
  const state=n=>call("erp_order_handoff_pickup_v2",[[String(n)]]).then(x=>x[String(n)]);
  const page=(mode,tab)=>call("erp_order_handoff_page_v2",[mode,mode,tab,"",null]).then(x=>x.orders.map(o=>o.orderNumber));
  const exact=(mode,n)=>call("erp_order_handoff_exact_v1",[mode,mode,String(n)]).then(r=>r.orders[0]);
  const photos=[{name:"owner.jpg",url:"https://example.invalid/owner.jpg"}];
  const final=[{name:"warehouse.jpg",url:"https://example.invalid/warehouse.jpg"}];
  const act=(rev, action, qty={}, images=photos, actor=action==="check-in"?"warehouse":"operator",ids=["1","2","3"])=>
    call("erp_withdrawal_return_v1",[actor,"143",action,rev,ids,qty,images]);
  const net=async()=>(await db.query("SELECT source_order_id, owner_a_done::int as owner, owner_b_done::int as other FROM stocktaking WHERE source_order_number=143 ORDER BY id")).rows.map(Object.values);
  let v=await state(143);
  assert.equal(v.withdrawalReturn,true);
  assert.equal(v.state,"ready");
  assert.deepEqual(v.readyById,{"1":10,"2":2});
  assert.equal(await exact("accounts",143),undefined);
  assert.ok((await page("accounts","pending_accounts")).includes("144"));
  assert.ok(!(await page("accounts","pending_accounts")).includes("143"));
  assert.equal(await exact("warehouse",143),undefined);
  assert.equal((await state(145)).state,"review_pending");
  assert.equal((await state(146)).withdrawalReturn,undefined);
  assert.deepEqual(await page("warehouse","collected"),["148"]);
  assert.deepEqual(await page("warehouse","withdrawal_received"),["146"]);
  assert.deepEqual(await page("warehouse","ready"),[]);
  assert.deepEqual(await page("warehouse","withdrawal_receiving"),["149"]);
  const oldReturn = (await call("erp_order_handoff_page_v2",["warehouse","warehouse","withdrawal_received","Legacy",null])).orders[0];
  assert.equal(oldReturn.state,"collected"); // Not a verified warehouse check-in.
  assert.equal(oldReturn.withdrawalReturn,undefined);
  assert.equal((await exact("warehouse",146)).state,"collected");
  await assert.rejects(call("erp_order_handoff_page_v2",["owner","warehouse","withdrawal_receiving","",null]),/page access required/);
  await assert.rejects(db.exec("UPDATE orders SET status='Shipped',quantity_received_by_operations=-1 WHERE id=1"),/Accounts approval/);
  await assert.rejects(act(v.revision,"pickup",{"1":6},[]),/photos/);
  await assert.rejects(act(v.revision,"pickup",{"1":6},photos,"operator",["1"]),/scope/);
  await assert.rejects(act(v.revision,"pickup",{"1":6,"2":3}),/exceeds/);
  assert.deepEqual(await net(),[]);
  assert.deepEqual(await act(v.revision,"pickup",{"1":6}),{ok:true});
  await assert.rejects(act(v.revision,"pickup",{"1":6}),/changed/);
  assert.deepEqual(await net(),[[1,-6,null]]);
  v=await state(143);
  assert.deepEqual(v.readyById,{"1":4,"2":2});
  assert.deepEqual(await page("warehouse","withdrawal_receiving"),["149","143"]);
  let order=await exact("warehouse",143);
  assert.equal(order.items[0].inTransitQty,6);
  assert.equal(order.items[0].pickupQty,4);
  assert.equal(order.items[0].unitPrice,undefined);
  await assert.rejects(act(v.revision,"check-in",{"1":5},[],"viewer"),/edit access/);
  await assert.rejects(act(v.revision,"check-in",{"1":7},[]),/exceeds/);
  await assert.rejects(act(v.revision,"close",{},final),/receive all/);
  await assert.rejects(db.exec("UPDATE orders SET status='Arrived' WHERE id=1"),/Withdrawal/);
  await act(v.revision,"check-in",{"1":5},[]);
  v=await state(143);
  order=await exact("warehouse",143);
  assert.equal(order.items[0].inTransitQty,1);
  assert.deepEqual(await net(),[[1,-6,null]]);
  await act(v.revision,"pickup",{"1":4,"2":2});
  v=await state(143);
  assert.deepEqual(await net(),[[1,-10,null],[2,-2,null]]);
  await assert.rejects(act(v.revision,"close",{},final),/receive all/);
  await act(v.revision,"check-in",{"1":5,"2":2},[]);
  v=await state(143);
  assert.equal(v.canClose,true);
  assert.ok((await page("warehouse","withdrawal_received")).includes("143"));
  await assert.rejects(act(v.revision,"close",{},[]),/photos/);
  await db.exec("UPDATE stocktaking SET owner_a_done=-1 WHERE source_order_id=2");
  await assert.rejects(act(v.revision,"close",{},final),/debit was changed/);
  await db.exec("UPDATE stocktaking SET owner_a_done=-2 WHERE source_order_id=2");
  await act(v.revision,"close",{},final);
  await assert.rejects(act(v.revision,"close",{},final),/closed/);
  assert.deepEqual(await net(),[[1,-10,null],[2,-2,null]]);
  assert.equal((await state(143)).state,"withdrawal_closed");
  assert.ok((await page("warehouse","withdrawal_received")).includes("143"));
  const events=await call("erp_withdrawal_receipt_history_v1",["143"]);
  assert.deepEqual(events.map(e=>[e.action,e.photos.length]),[["pickup",1],["check-in",0],["pickup",1],["check-in",0],["close",1]]);
  assert.equal(events[0].photos[0].name,"owner.jpg");
  assert.equal(events.at(-1).photos[0].name,"warehouse.jpg");
  const finalRows=(await db.query("SELECT status,order_receipt FROM orders WHERE id IN (1,2,3) ORDER BY id")).rows;
  assert.deepEqual(finalRows.map(r=>r.status),["Arrived","Arrived","In progress"]);
  assert.deepEqual(finalRows[0].order_receipt,final);
  assert.deepEqual((await db.query("SELECT status,quantity_received_by_operations::int qty FROM orders WHERE id=6")).rows,[{status:"Arrived",qty:0}]);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(call("erp_withdrawal_receipt_history_v1",["143"]),/permission denied/);
  await db.exec("RESET ROLE");
  // Exercise the real existing approval triggers and signature adapter on a
  // new signed Withdrawal, not a fixture that only assigns Approved flags.
  await db.exec(`CREATE TABLE team_member_sv_schools(team_member_id text,visible_team_member_id text);
    INSERT INTO team_member_sv_schools VALUES ('operator','owner'); ALTER TABLE orders ADD COLUMN product_id text;
    ALTER TABLE orders ADD COLUMN reason text;`);
  await db.exec(readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql", import.meta.url),"utf8"));
  for (const n of ["signature-foundation","approval-engine","signature-approval-settings","orders-review-sign-approve"])
    await db.exec(sql("2026-11-30-"+n+"-v1"));
  const features=["orders.review.view","orders.review.view_details","orders.review.approve","orders.review.bulk_approve","account.view","account.signature_settings_manage"];
  await db.query("SELECT * FROM public.erp_replace_member_feature_grants($1,$2,true)",["operator",JSON.stringify(features.map(key=>({key,allowed:true,scope:"all"})))]);
  const key="orders.review.withdraw_products";
  assert.equal((await call("erp_approval_settings_save_v1",["operator","Operations",key,null,true,"single",JSON.stringify([{memberId:"operator",label:"Operations"}])])).ok,true);
  const px=Buffer.alloc(SIGNATURE_PIXELS);
  for(let x=40;x<400;x++) for(let i=0;i<4;i++) px[(75+Math.floor(Math.sin(x/15)*20)+i)*SIGNATURE_WIDTH+x]=255;
  const image=encodeSignaturePng(px.toString("base64"));
  await call("erp_signature_save_v1",["operator",null,image.png,image.digest,"draw"]);
  const signedId=String((await db.query(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,quantity_requested,quantity_remaining,status)
    VALUES(147,'Withdraw Products','owner','Owner','Signed part',-3,-3,'Under Supervision') RETURNING id`)).rows[0].id);
  assert.equal((await state(147)).state,"review_pending");
  const args=["147",key,"operator","Operations"];
  const read=()=>call("erp_orders_review_sign_v1",[...args,"read",null,null,null,null,null,false,true,true]);
  const signed=await read();
  const approved=await call("erp_orders_review_sign_v1",[...args,"decide",signed.request.id,signed.request.documentRevision,signed.signatureVersion,"approve",null,true,true,true]);
  assert.equal(approved.status,"approved",JSON.stringify({approved,signed}));
  const signedAct=async (step,qty,images)=>{
    const current=await state(147);
    return call("erp_withdrawal_return_v1",[step==="check-in"?"warehouse":"operator","147",step,current.revision,[signedId],qty,images]);
  };
  await signedAct("pickup",{[signedId]:3},photos);
  await signedAct("check-in",{[signedId]:3},[]);
  await signedAct("close",{},final);
  assert.equal((await read()).request.status,"approved");
  assert.equal((await read()).request.documentRevision,signed.request.documentRevision);
  assert.equal((await state(147)).state,"withdrawal_closed");
 } finally { await db.close(); }
});
