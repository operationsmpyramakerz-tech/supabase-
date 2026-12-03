import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const read=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");

test("legacy missing owner IDs resolve only unambiguously; approvals and receipt guards remain intact",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
   CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
   CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
   CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     order_number bigint,order_type text,team_member_id text,team_member_name text,product_name text,
     unit_price numeric,quantity_requested numeric,quantity_received_by_operations numeric DEFAULT 0,
     quantity_remaining numeric,status text,sv_approval text,operations_approval text,rejected_reason text,
     issue_description text,order_receipt jsonb,person_received_by_operations text);
   INSERT INTO team_members VALUES
     ('accounts','Accountant',true),('warehouse','Storekeeper',true),('viewer','Viewer',true),
     ('liberty','Liberty IG',true),('qis','QIS',true),('other','Other Owner',true),
     ('near','Liberty IG 2',true),('dup1','Duplicate School',true),('dup2','Duplicate School',false);`);
  // Synthetic order numbers model the reported symptom, not actual production data.
  const insert=async(n,id,name,part="Motor",sv="Approved",status="In progress",type="Request Products",received=0,issue=null)=>db.query(`
   INSERT INTO orders(order_number,team_member_id,team_member_name,product_name,sv_approval,status,order_type,
    unit_price,quantity_requested,quantity_received_by_operations,quantity_remaining,issue_description)
   VALUES($1,$2,$3,$4,$5,$6,$7,19,2,$8::numeric,2-$8::numeric,$9)`,[n,id,name,part,sv,status,type,received,issue]);
  await insert(143,null,"Liberty IG");
  await insert(143," ","  LIBERTY ig ","Wheel");
  await insert(144,"liberty","Liberty IG");
  await insert(144,null,"Liberty IG","Wheel");
  await insert(145,null,"Liberty IG");
  await insert(145,"other","Other Owner","Archive","Approved","Archived");
  await insert(149,"","QIS");
  await insert(150,null,"Liberty IG");
  await insert(150,null,"Liberty IG","Rejected component","Rejected");
  await insert(151,null,"Liberty IG");
  await insert(151,null,"Liberty IG","Pending component","Pending");
  await insert(152,null,"Liberty IG","Rejected","Rejected");
  await insert(153,null,"Liberty IG","Returned","Pending","Under Supervision");
  await insert(154,null,"Liberty IG","Delivered","Approved","Delivered","Request Products",2);
  await insert(155,null,"Liberty IG","Archived","Approved","Archived");
  await insert(160,"liberty","Liberty IG");
  await insert(160,"other","Liberty IG","Conflicting explicit ID");
  await insert(161,null,"Unknown Owner");
  await insert(162,null,"Duplicate School");
  await insert(163,null,"Liberty");
  await insert(164,null,null);
  await insert(165,"other","Other Owner");
  await insert(165,null,"Liberty IG","Conflicting owner");
  await insert(166,null,"Liberty IG");
  await insert(166,null,"Liberty IG","Different order type","Approved","In progress","Withdraw Products");
  await insert(167,null,"Liberty IG","Proposal","Approved","In progress","Request Products",0,"Created from proposal: P1");
  await insert(168,null,"Liberty IG","Maintenance","Approved","In progress","Request Maintenance");
  await insert(180,"liberty","Old display name");
  await insert(180,"liberty","Liberty IG","Wheel");
  await insert(181,null,"QIS","Mapping change test");
  await insert(182,null,"QIS","Pending components");
  await insert(182,null,"QIS","Missing approval",null);
  await insert(183,null,"QIS","Pending ops rejection");
  await db.exec("UPDATE orders SET operations_approval='Rejected' WHERE order_number=183");
  await db.exec(read("2026-12-01-order-accounts-warehouse-handoff-v1.sql"));
  await db.exec(read("2026-12-02-order-handoff-list-pagination-v2.sql"));
  await db.exec(`INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
   INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';
   INSERT INTO team_member_page_access SELECT 'viewer',id,true,'view' FROM app_pages WHERE page_key='accounts-orders';`);
  const call=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const status=n=>call("erp_order_handoff_status_v1",[[String(n)]]).then(r=>r[n]);
  const exact=(actor,mode,n)=>call("erp_order_handoff_exact_v1",[actor,mode,String(n)]);
  const page=(actor,mode,tab,query="",cursor=null)=>call("erp_order_handoff_page_v2",[actor,mode,tab,query,cursor]);
  const decide=(actor,mode,n,revision)=>call("erp_order_handoff_decide_v1",[actor,mode,String(n),revision]);
  const source=async n=>(await db.query("SELECT erp_order_handoff_private.source($1) AS result",[String(n)])).rows[0].result;
  const snapshot=async()=>(await db.query(`SELECT
   (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM orders o) AS orders,
   (SELECT jsonb_agg(to_jsonb(h) ORDER BY order_number) FROM erp_order_handoff_private.handoffs h) AS handoffs,
   (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM erp_order_handoff_private.events e) AS events`)).rows[0];
  for(const n of [143,144,145,149,150,181]) assert.equal(await status(n),"invalid");
  assert.equal((await exact("accounts","accounts",143)).orders.length,0);
  const ordinary=(await exact("accounts","accounts",180)).orders[0];
  assert.equal((await decide("accounts","accounts",180,ordinary.revision)).order.state,"preparing");
  assert.equal((await decide("warehouse","warehouse",180,ordinary.revision)).order.state,"ready");
  const ordinarySource=await source(180);
  const before=await snapshot();
  for(let i=0;i<2;i++) await db.exec(read("2026-12-03-order-handoff-legacy-owner-v1.sql"));
  assert.deepEqual(await snapshot(),before);
  assert.deepEqual(await source(180),ordinarySource);
  assert.equal(await status(180),"ready");
  const expected=[181,150,149,145,144,143].map(String);
  assert.deepEqual((await page("accounts","accounts","pending_accounts")).orders.map(o=>o.orderNumber),expected);
  assert.deepEqual((await call("erp_order_handoff_list_v1",["accounts","accounts","pending_accounts","",null])).orders.map(o=>o.orderNumber),expected);
  for(const n of [143,144,145,149,150,181]){
   assert.equal(await status(n),"pending_accounts");
   assert.equal((await page("accounts","accounts","pending_accounts","ORD-"+n)).orders.length,1);
   assert.equal((await exact("accounts","accounts",n)).orders[0].state,"pending_accounts");
   assert.equal((await exact("warehouse","warehouse",n)).orders.length,0);
  }
  assert.equal((await source(143)).ownerId,"liberty");
  assert.equal((await exact("accounts","accounts",143)).orders[0].items.length,2);
  assert.equal((await exact("accounts","accounts",145)).orders[0].items.length,1);
  assert.deepEqual((await exact("accounts","accounts",150)).orders[0].items.map(i=>i.name),["Motor"]);
  for(const n of [160,161,162,163,164,165,166]) assert.equal(await status(n),"invalid");
  for(const n of [151,152,153,182,183]) assert.equal(await status(n),"review_pending");
  for(const n of [155,167,168]) assert.equal(await status(n),"not_applicable");
  assert.equal(await status(154),"legacy");
  assert.equal((await exact("accounts","accounts",154)).orders[0].state,"collected");
  const first=(await exact("accounts","accounts",143)).orders[0];
  assert.equal((await exact("viewer","accounts",143)).canAct,false);
  await assert.rejects(decide("viewer","accounts",143,first.revision),/Edit access required/);
  assert.equal((await decide("warehouse","warehouse",143,first.revision)).ok,false);
  await assert.rejects(db.exec("UPDATE orders SET status='Shipped' WHERE order_number=143"),/Ready for Pickup/);
  assert.equal((await decide("accounts","accounts",143,first.revision)).order.state,"preparing");
  const w=(await exact("warehouse","warehouse",143)).orders[0];
  assert.ok(w.items.every(item=>!Object.hasOwn(item,"unitPrice")));
  assert.equal((await decide("warehouse","warehouse",143,w.revision)).order.state,"ready");
  await db.exec("UPDATE orders SET status='Shipped',person_received_by_operations='Operator' WHERE order_number=143");
  assert.equal(await status(143),"collected");
  // A directory remap cannot transfer an earlier financial approval.
  const mapped=(await exact("accounts","accounts",181)).orders[0];
  await decide("accounts","accounts",181,mapped.revision);
  await db.exec("UPDATE team_members SET name='Former QIS' WHERE id='qis'; INSERT INTO team_members VALUES ('new-qis','QIS',true)");
  assert.equal(await status(181),"pending_accounts");
  assert.notEqual((await exact("accounts","accounts",181)).orders[0].revision,mapped.revision);
  assert.equal((await decide("warehouse","warehouse",181,mapped.revision)).ok,false);
  // Ambiguous directory matches cannot be used for a new approval.
  await db.exec("INSERT INTO team_members VALUES ('duplicate-qis','QIS',true)");
  assert.equal(await status(181),"invalid");
  assert.equal((await exact("accounts","accounts",181)).orders.length,0);
  assert.equal(await status(180),"ready");
  for(const role of ["anon","authenticated"]){
   assert.equal((await db.query("SELECT has_function_privilege($1,'erp_order_handoff_private.source(text)','EXECUTE') allowed",[role])).rows[0].allowed,false);
   await db.exec("SET ROLE "+role);
   await assert.rejects(exact("accounts","accounts",144),/permission denied/);
   await db.exec("RESET ROLE");
  }
 }finally{await db.close();}
});
