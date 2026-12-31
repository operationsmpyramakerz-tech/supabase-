import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {encodeSignaturePng,SIGNATURE_PIXELS,SIGNATURE_WIDTH} from "../lib/signature-image-policy.mjs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/"+name+".sql",import.meta.url),"utf8");
test("warehouse-first approved request, signed accounts release, procurement shortages, and legacy continuity",async()=>{
 const db=new PGlite();
 try {
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true,school text);
 CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
 CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
 CREATE TABLE team_member_sv_schools(team_member_id text,visible_team_member_id text,visible_team_member_name text);
 CREATE TABLE erp_member_feature_profiles(team_member_id text PRIMARY KEY,enabled boolean,version bigint);
 CREATE TABLE erp_member_feature_grants(team_member_id text,permission_key text,is_allowed boolean,data_scope text);
 CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,order_type text,team_member_id text,team_member_name text,
 product_name text,product_id text,customize_id text,product_url text,unit_price numeric,quantity_requested numeric,quantity_progress numeric,
 quantity_edited_by_supervisor numeric,quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric,status text,
 sv_approval text,operations_approval text,rejected_reason text,issue_description text,order_receipt jsonb,maintenance_receipt jsonb,person_received_by_operations text,receipt_number text,reason text);
 CREATE TABLE stocktaking(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,source_order_id bigint);
 INSERT INTO team_members VALUES ('accounts','Accounts',true,NULL),('warehouse','Warehouse',true,NULL),('buyer','Buyer',true,NULL),('viewer','Viewer',true,NULL),('owner','Owner',true,NULL),('other','Other',true,NULL);
 INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,product_id,customize_id,unit_price,quantity_requested,quantity_progress,quantity_remaining,status,sv_approval)
 VALUES(100,'Request Products','owner','Owner','Legacy','L','L',5,2,2,2,'In progress','Approved'),
 (101,'Request Products','owner','Owner','Legacy ready','LR','LR',5,2,2,2,'In progress','Approved'),
 (102,'Request Products','owner','Owner','New A','A','A',5,10,10,10,'Under supervision',NULL),
 (102,'Request Products','owner','Owner','New B','B','B',7,3,3,3,'Under supervision',NULL),
 (102,'Request Products','owner','Owner','Rejected line','R','R',3,7,7,7,'Under supervision',NULL),
 (103,'Withdraw Products','owner','Owner','Return','W','W',5,-2,-2,-2,'Under supervision',NULL);`);
 for(const n of ["2026-11-18-order-supervision-notifications-v464","2026-11-30-signature-foundation-v1","2026-12-01-order-accounts-warehouse-handoff-v1","2026-12-01-order-handoff-delivered-history-v2","2026-12-02-order-handoff-list-pagination-v2","2026-12-03-order-handoff-legacy-owner-v1","2026-12-03-warehouse-partial-preparation-v1","2026-12-02-order-handoff-exact-read-v1","2026-12-08-withdrawal-return-workflow-v1","2026-12-13-warehouse-order-page-split-v1","2026-12-10-procurement-shortages-v1","2026-12-10-procurement-order-status-v1","2026-12-10-procurement-partial-purchase-v1","2026-12-10-procurement-pricing-history-v1","2026-12-10-procurement-receive-on-ready-v1","2026-12-11-order-page-member-visibility-v1","2026-12-11-procurement-detailed-permissions-v1","2026-12-11-procurement-management-v1","2026-12-13-accounts-order-signature-v1"]) await db.exec(sql(n));
 await db.exec(`INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';
 INSERT INTO team_member_page_access SELECT 'viewer',id,true,'view' FROM app_pages WHERE page_key='warehouse-orders';
 INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
 INSERT INTO team_member_page_access SELECT 'buyer',id,true,'edit' FROM app_pages WHERE page_key='procurement-orders';`);
 const call=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
 const exact=async(mode,n)=>(await call("erp_order_handoff_exact_v1",[mode,mode,String(n)])).orders[0];
 const list=(mode,tab,q="")=>call("erp_order_handoff_page_v2",[mode,mode,tab,q,null]);
 const classify=(n,rev,qty,actor="warehouse")=>call("erp_order_handoff_classify_v1",[actor,String(n),rev,qty]);
 const sign=(n,rev,version)=>call("erp_accounts_order_sign_v1",["accounts",String(n),rev,version,true]);
 const pickup=n=>call("erp_order_handoff_pickup_v2",[[String(n)]]).then(x=>x[n]);
 const ledger=()=>db.query("SELECT * FROM erp_order_handoff_private.procurement_referrals ORDER BY id").then(x=>x.rows);
 const procure=()=>call("erp_procurement_orders_v3",["buyer","procurement","not_started",null,null,null]);
 const pixels=Buffer.alloc(SIGNATURE_PIXELS);
 for(let x=35;x<440;x++) for(let t=0;t<4;t++) pixels[(65+Math.floor(Math.sin(x/15)*18)+t)*SIGNATURE_WIDTH+x]=255;
 const ink=encodeSignaturePng(pixels.toString("base64"));
 const saved=await call("erp_signature_save_v1",["accounts",null,ink.png,ink.digest,"draw"]);
 const version=saved.version;
 assert.equal((await sign(101,(await exact("accounts",101)).revision,version)).ok,true);
 const old=await exact("warehouse",101);
 assert.equal((await call("erp_order_handoff_prepare_v1",["warehouse","101",old.revision,{"2":2}])).ok,true);
 const before=(await db.query("SELECT * FROM orders ORDER BY id")).rows;
 const migration=sql("2026-12-31-warehouse-first-request-products-v1");
 await db.exec(migration); await db.exec(migration);
 assert.deepEqual((await db.query("SELECT * FROM orders ORDER BY id")).rows,before);
 assert.equal((await exact("accounts",100)).state,"pending_accounts");
 assert.equal((await exact("warehouse",101)).state,"ready");
 assert.equal(await exact("warehouse",102),undefined);
 await db.exec("UPDATE orders SET sv_approval=CASE WHEN product_id='R' THEN 'Rejected' ELSE 'Approved' END,status='In progress' WHERE order_number=102");
 const start=await exact("warehouse",102);
 assert.equal(start.state,"warehouse_review");
 assert.equal(start.items.length,2);
 assert.equal(start.items.some(x=>x.unitPrice!=null),false);
 assert.equal(await exact("accounts",102),undefined);
 assert.equal((await list("warehouse","preparing","ORD-102")).orders[0].state,"warehouse_review");
 assert.deepEqual((await list("accounts","pending_accounts","ORD-102")).orders,[]);
 assert.equal((await sign(102,start.revision,version)).ok,false);
 assert.equal((await pickup(102)).state,"warehouse_review");
 assert.equal((await call("erp_procurement_send_shortages_v1",["warehouse","102",start.revision])).ok,false);
 await assert.rejects(classify(102,start.revision,{"3":4,"4":3},"viewer"),/Warehouse edit access/);
 assert.equal((await classify(102,start.revision,{"3":4})).ok,false);
 assert.equal((await classify(102,start.revision,{"3":11,"4":3})).ok,false);
 await call("erp_order_page_members_save_v1",["warehouse","orders.warehouse",true,["other"],null]);
 await assert.rejects(classify(102,start.revision,{"3":4,"4":3}),/Warehouse access required/);
 await call("erp_order_page_members_save_v1",["warehouse","orders.warehouse",true,["owner"],1]);
 assert.equal((await classify(102,start.revision,{"3":4,"4":3})).sentToAccounts,true);
 assert.equal((await classify(102,start.revision,{"3":4,"4":3})).ok,false);
 const pending=await exact("accounts",102);
 assert.equal(pending.state,"pending_accounts"); assert.notEqual(pending.revision,start.revision);
 assert.deepEqual(pending.items.map(i=>[i.assessedReadyQty,i.assessedPurchaseQty]),[[4,6],[3,0]]);
 assert.equal((await list("accounts","pending_accounts","ORD-102")).orders.length,1);
 assert.equal(await exact("warehouse",102),undefined);
 assert.equal((await pickup(102)).state,"pending_accounts");
 await assert.rejects(call("erp_order_handoff_receive_v2",["102",{"3":1},"Operations","R1",null,pending.revision]),/Warehouse preparation changed/);
 assert.equal((await ledger()).length,0);
 assert.equal((await sign(102,start.revision,version)).ok,false);
 const approval=await sign(102,pending.revision,version);
 assert.equal(approval.warehouseFirst,true); assert.ok(approval.referralId);
 assert.equal((await sign(102,pending.revision,version)).ok,false);
 assert.equal((await ledger()).length,1);
 const ready=await pickup(102);
 assert.equal(ready.state,"ready");assert.deepEqual(ready.readyById,{"3":4,"4":3});
 assert.equal((await list("warehouse","ready","ORD-102")).orders.length,1);
 assert.equal((await list("accounts","approved","ORD-102")).orders.length,1);
 assert.deepEqual((await procure()).orders[0].items.map(i=>[i.name,i.qty]),[["New A",6]]);
 await assert.rejects(call("erp_order_handoff_receive_v2",["102",{"3":5},"Operations","R1",null,ready.revision]),/exceeds the Warehouse-ready/);
 const ops=await call("erp_order_handoff_receive_v2",["102",{"3":4,"4":3},"Operations","R1",null,ready.revision]);
 assert.equal(ops.success,true);
 assert.equal((await pickup(102)).state,"preparing");
 assert.deepEqual((await procure()).orders[0].items.map(i=>[i.name,i.qty]),[["New A",6]]);
 const purchase=(await procure()).orders[0];
 const bought=await call("erp_procurement_component_transition_v1",["buyer",purchase.referralId,"purchase",purchase.revision,{[purchase.items[0].id]:6}]);
 assert.equal(bought.ok,true);
 const latest=await exact("warehouse",102);
 const receipt=await call("erp_order_handoff_prepare_with_procurement_v1",["warehouse","102",latest.revision,{"3":6}]);
 assert.equal(receipt.ok,true);assert.equal(receipt.procurementReceived,true);
 assert.deepEqual((await pickup(102)).readyById,{"3":6,"4":0});
 const last=await pickup(102);
 assert.equal((await call("erp_order_handoff_receive_v2",["102",{"3":6},"Operations","R2",null,last.revision])).success,true);
 assert.equal((await pickup(102)).state,"collected");
 assert.equal((await call("erp_procurement_orders_v3",["buyer","procurement","delivered",null,null,null])).orders[0].items[0].qty,6);
 await db.exec("UPDATE orders SET sv_approval='Approved',status='In progress' WHERE order_number=103");
 // Withdrawal remains on its existing route, never warehouse-review.
 assert.notEqual((await pickup(103)).state,"warehouse_review");
 assert.equal((await sign(100,(await exact("accounts",100)).revision,version)).ok,true);
 const legacyWarehouse=await exact("warehouse",100);
 assert.equal(legacyWarehouse.state,"preparing");
 assert.equal((await call("erp_order_handoff_prepare_v1",["warehouse","100",legacyWarehouse.revision,{"1":1}])).ok,true);
 assert.equal((await call("erp_procurement_send_shortages_v1",["warehouse","100",(await exact("warehouse",100)).revision])).ok,true);
 const originalSignature=await call("erp_accounts_order_signature_read_v1",["accounts","accounts","102"]);
 assert.equal(originalSignature.version,version);
 assert.equal(originalSignature.name,"Accounts");
 for(const [n,available] of [[104,0],[105,5],[106,2]]) {
   await db.query("INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,product_id,unit_price,quantity_requested,quantity_remaining,status,sv_approval) VALUES($1,'Request Products','owner','Owner','Test part','P',5,5,5,'In progress','Approved')",[n]);
   const wh=await exact("warehouse",n);
   assert.equal(wh.state,"warehouse_review");
   const id=wh.items[0].id;
   assert.equal((await classify(n,wh.revision,{[id]:available})).ok,true);
   let ac=await exact("accounts",n);
   if(n===106) {
     await db.query("UPDATE orders SET quantity_requested=6 WHERE order_number=$1",[n]);
     assert.equal(await exact("accounts",n),undefined);
     assert.equal((await sign(n,ac.revision,version)).ok,false);
     const rewritten=await exact("warehouse",n);
     assert.equal(rewritten.state,"warehouse_review");
     assert.equal((await classify(n,rewritten.revision,{[id]:0})).ok,true);
     ac=await exact("accounts",n);
   }
   const result=await sign(n,ac.revision,version);
   assert.equal(result.ok,true);
   assert.equal(Boolean(result.referralId),n!==105);
 }
 const referrals=await ledger();assert.equal(referrals.length,4);
 assert.equal((await pickup(104)).state,"preparing");
 assert.equal((await pickup(105)).state,"ready");
 await db.exec(migration);
 assert.equal((await ledger()).length,4);
 await db.exec("SET ROLE authenticated");
 await assert.rejects(classify(107,"a".repeat(32),{"9":0}),/permission denied/);
 await db.exec("RESET ROLE");
 }finally{await db.close()}
});
