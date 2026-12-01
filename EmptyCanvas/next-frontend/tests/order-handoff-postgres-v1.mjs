import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const migration=readFileSync(new URL("../sql/2026-12-01-order-accounts-warehouse-handoff-v1.sql",import.meta.url),"utf8");
test("Accounts/Warehouse sequence, permissions, cutover, revision invalidation and real database receipt guard",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
   CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
   CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
   CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,order_type text,team_member_id text,team_member_name text,product_name text,reason text,priority_level text,unit_price numeric,quantity_requested numeric,quantity_edited_by_supervisor numeric,quantity_received_by_operations numeric DEFAULT 0,status text,sv_approval text,operations_approval text,rejected_reason text,issue_description text,order_receipt jsonb,person_received_by_operations text);
   INSERT INTO team_members VALUES ('accounts','Accountant',true),('warehouse','Storekeeper',true),('viewer','Viewer',true),('owner','Owner',true);
   INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,unit_price,quantity_requested,status,sv_approval) VALUES
    (1,'Request Products','owner','Owner','Motor',10,2,'In progress','Approved'),
    (1,'Request Products','owner','Owner','Cable',3,4,'In progress','Approved'),
    (2,'Withdraw Products','owner','Owner','Wheel',8,3,'In progress','Approved'),
    (3,'Request Maintenance','owner','Owner','Repair',8,1,'In progress','Approved'),
    (4,'Request Products','owner','Owner','Legacy shipped',1,3,'Shipped','Approved'),
    (5,'Request Products','owner','Owner','Pending',1,3,'Under Supervision',NULL),
    (6,'Request Products','owner','Owner','Archived',1,3,'Archived','Approved');`);
  await db.exec(migration); await db.exec(migration);
  await db.exec(`INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
  INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';
  INSERT INTO team_member_page_access SELECT 'viewer',id,true,'view' FROM app_pages WHERE page_key='accounts-orders';`);
  const call=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const list=(actor,mode,tab="all")=>call("erp_order_handoff_list_v1",[actor,mode,tab,"",null]);
  const decide=(actor,mode,n,revision)=>call("erp_order_handoff_decide_v1",[actor,mode,String(n),revision]);
  const status=n=>call("erp_order_handoff_status_v1",[[String(n)]]).then(x=>x[n]);
  let a=await list("accounts","accounts"); assert.deepEqual(a.orders.map(o=>o.orderNumber),["2","1"]); assert.equal(a.canAct,true); assert.equal((await list("viewer","accounts")).canAct,false);
  assert.equal((await list("warehouse","warehouse")).orders.length,0);
  await assert.rejects(list("warehouse","accounts"),/page access required/);
  let first=a.orders.find(o=>o.orderNumber==="1");
  assert.equal(first.items.length,2);assert.equal(first.state,"pending_accounts");
  await assert.rejects(decide("viewer","accounts",1,first.revision),/Edit access required/);
  assert.equal((await decide("warehouse","warehouse",1,first.revision)).ok,false);
  await assert.rejects(db.exec("UPDATE orders SET status='Shipped' WHERE order_number=1"),/Ready for Pickup/);
  assert.equal((await decide("accounts","accounts",1,first.revision)).order.state,"preparing");
  await assert.rejects(db.exec("UPDATE orders SET quantity_received_by_operations=1 WHERE order_number=1"),/Ready for Pickup/);
  let w=(await list("warehouse","warehouse")).orders[0];
  assert.equal(w.accountsBy,"Accountant"); assert.ok(w.items.every(item=>!Object.hasOwn(item,'unitPrice')));
  await db.exec("UPDATE orders SET quantity_requested=3 WHERE order_number=1 AND product_name='Motor'");
  assert.equal(await status(1),"pending_accounts");
  assert.equal((await decide("warehouse","warehouse",1,w.revision)).ok,false);
  first=(await list("accounts","accounts")).orders.find(o=>o.orderNumber==="1");
  await decide("accounts","accounts",1,first.revision);
  w=(await list("warehouse","warehouse")).orders[0];
  assert.equal((await decide("warehouse","warehouse",1,w.revision)).order.state,"ready");
  assert.equal(await status(1),"ready");
  await db.exec("UPDATE orders SET sv_approval='Rejected' WHERE order_number=1");
  assert.equal(await status(1),"review_pending");
  await db.exec("UPDATE orders SET sv_approval='Approved' WHERE order_number=1");
  assert.equal(await status(1),"pending_accounts");
  first=(await list("accounts","accounts")).orders.find(o=>o.orderNumber==="1");
  await decide("accounts","accounts",1,first.revision);
  w=(await list("warehouse","warehouse")).orders[0]; await decide("warehouse","warehouse",1,w.revision);
  await db.exec("UPDATE orders SET status='Shipped',person_received_by_operations='Operator' WHERE order_number=1");
  assert.equal(await status(1),"collected");
  await db.exec("UPDATE orders SET quantity_received_by_operations=quantity_requested,status='Arrived' WHERE order_number=1");
  assert.equal(await status(1),"collected");
  await db.exec("UPDATE orders SET status='Arrived',quantity_received_by_operations=1 WHERE order_number IN (3,4)");
  assert.equal(await status(4),"legacy");
  assert.equal(await status(3),"not_applicable");
  await assert.rejects(db.exec("UPDATE orders SET status='Shipped' WHERE order_number=5"),/Ready for Pickup/);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(db.query("SELECT public.erp_order_handoff_status_v1(ARRAY['1'])"),/permission denied/);
  await db.exec("RESET ROLE");
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_order_handoff_private.events WHERE order_number='1' AND event_type='collected'")).rows[0].n,1);
  // Approved active rows only; archived and rejected rows are not prepared.
  await db.exec(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,quantity_requested,status,sv_approval) VALUES
    (7,'Request Products','owner','Owner','Approved',2,'In progress','Approved'),
    (7,'Request Products','owner','Owner','Rejected',2,'In progress','Rejected'),
    (7,'Request Products','owner','Owner','Archived',2,'Archive','Approved');`);
  const mixed=(await list("accounts","accounts")).orders.find(o=>o.orderNumber==="7");
  assert.equal(mixed.items.length,1); assert.equal(mixed.items[0].name,"Approved");
  await db.exec("UPDATE team_member_page_access SET is_enabled=false WHERE team_member_id='accounts'");
  await assert.rejects(decide("accounts","accounts",7,mixed.revision),/Edit access required/);
  await assert.rejects(list("accounts","accounts"),/page access required/);
  // Existing non-review proposal path and archived history remain distinct.
  await db.exec("INSERT INTO orders(order_number,order_type,team_member_id,product_name,quantity_requested,status,sv_approval,issue_description) VALUES (8,'Request Products','owner','Proposal',2,'In progress','Approved','Created from proposal: P1')");
  assert.equal(await status(8),"not_applicable");
  await db.exec("UPDATE orders SET status='Shipped' WHERE order_number=8");
  assert.equal(await status(8),"not_applicable");
 }finally{await db.close();}
});
