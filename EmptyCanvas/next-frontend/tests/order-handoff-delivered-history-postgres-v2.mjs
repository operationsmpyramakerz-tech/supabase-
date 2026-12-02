import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const read = name => readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
const v1 = read("2026-12-01-order-accounts-warehouse-handoff-v1.sql");
const v2 = read("2026-12-01-order-handoff-delivered-history-v2.sql");
const v3 = read("2026-12-02-order-handoff-exact-read-v1.sql");

test("historical delivery is visible read-only in both departments; live workflow, RLS, search and cursor are preserved",async()=>{
 const db = new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
   CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
   CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
   CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     order_number bigint,order_type text,team_member_id text,team_member_name text,product_name text,product_url text,reason text,
     priority_level text,unit_price numeric,quantity_requested numeric,quantity_edited_by_supervisor numeric,quantity_progress numeric,
     quantity_received_by_operations numeric,quantity_remaining numeric,status text,sv_approval text,operations_approval text,
     rejected_reason text,issue_description text,order_receipt jsonb,person_received_by_operations text);
   INSERT INTO team_members VALUES ('accounts','Accountant',true),('warehouse','Storekeeper',true),('viewer','Viewer',true),('owner','Owner',true);
   INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,unit_price,quantity_requested,quantity_received_by_operations,quantity_remaining,status,sv_approval) VALUES
     (181,'Request Products','owner','Owner','Completed motor',123.45,3,3,0,'Arrived','Approved'),
     (181,'Request Products','owner','Owner','Completed cable',3,4,4,0,'Delivered','Approved'),
     (180,'Withdraw Products','owner','Owner','Historical wheel',8,3,NULL,0,'Delivered',NULL),
     (179,'Request Products','owner','Owner','Partial motor',1,3,1,2,'Arrived','Approved'),
     (178,'Request Products','owner','Owner','Old shipment',1,3,3,0,'Shipped','Approved'),
     (177,'Request Maintenance','owner','Owner','Maintenance',1,3,3,0,'Arrived','Approved'),
     (176,'Request Products','owner','Owner','Archived',1,3,3,0,'Archived','Approved'),
     (175,'Request Products','owner','Owner','Confirmed component',1,3,3,0,'Arrived','Approved'),
     (175,'Request Products','owner','Owner','Rejected component',1,3,0,3,'In progress','Rejected'),
     (175,'Request Products','owner','Owner','Archived component',1,3,0,3,'Archived','Approved'),
     (174,'Request Products','owner','Owner','Mixed unfinished 1',1,3,3,0,'Arrived','Approved'),
     (174,'Request Products','owner','Owner','Mixed unfinished 2',1,3,3,0,'Shipped','Approved'),
     (173,'Request Products','owner','Owner','Pending approval',1,3,0,3,'In progress','Approved'),
     (172,'Request Products','owner','Owner','Still under review',1,3,0,3,'Under Supervision',NULL);
   INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,unit_price,quantity_requested,quantity_received_by_operations,quantity_remaining,status,sv_approval,issue_description)
    VALUES(171,'Request Products','owner','Owner','Proposal',1,3,3,0,'Arrived','Approved','Created from proposal: P1');`);
  await db.exec(v1);
  await db.exec(`INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
   INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';
   INSERT INTO team_member_page_access SELECT 'viewer',id,true,'view' FROM app_pages WHERE page_key='accounts-orders';`);
  const call = async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const list=(actor,mode,tab="all",query="",cursor=null)=>call("erp_order_handoff_list_v1",[actor,mode,tab,query,cursor]);
  const exact=(actor,mode,n)=>call("erp_order_handoff_exact_v1",[actor,mode,String(n)]);
  const decide=(actor,mode,order)=>call("erp_order_handoff_decide_v1",[actor,mode,order.orderNumber,order.revision]);
  const state=async n=>(await call("erp_order_handoff_status_v1",[[String(n)]]))[n];
  const snapshot=async()=> (await db.query("SELECT jsonb_agg(to_jsonb(o) ORDER BY id) AS rows FROM orders o")).rows[0].rows;
  const before=await snapshot();
  assert.deepEqual((await list("accounts","accounts")).orders.map(o=>o.orderNumber),["173"]);
  await db.exec(v2); await db.exec(v2);
  await db.exec(v3); await db.exec(v3);
  // Every exact read must match the existing authoritative list projection,
  // including missing, rejected, archived, old historical and current orders.
  for(const [actor,mode] of [["accounts","accounts"],["warehouse","warehouse"],["viewer","accounts"]]) {
    const visible=await list(actor,mode);
    for(let n=170;n<=182;n++){
      const result=await exact(actor,mode,n);
      assert.deepEqual(result.orders,visible.orders.filter(o=>o.orderNumber===String(n)));
      assert.equal(result.canAct,visible.canAct);
      assert.equal(result.nextCursor,null);
    }
  }
  await assert.rejects(exact("warehouse","accounts",181),/page access required/);
  await assert.rejects(exact("accounts","accounts","181 OR 1=1"),/Invalid order number/);
  await assert.rejects(exact("accounts","accounts","000181"),/Invalid order number/);
  assert.deepEqual(await snapshot(),before);
  const approved=(await list("accounts","accounts","approved")).orders;
  assert.deepEqual(approved.map(o=>o.orderNumber),["181","180","175"]);
  assert.ok(approved.every(o=>o.state==="collected"&&o.historicalDelivery===true));
  const first=approved[0];
  assert.equal(first.items.length,2);
  assert.equal(first.items[0].unitPrice,123.45);
  assert.equal(first.accountsAt,null);
  assert.equal(first.warehouseAt,null);
  assert.equal(first.collectedAt,null);
  assert.deepEqual(approved[2].items.map(i=>i.name),["Confirmed component"]);
  assert.deepEqual((await list("warehouse","warehouse","collected")).orders.map(o=>o.orderNumber),["181","180","175"]);
  assert.ok((await list("warehouse","warehouse")).orders.every(o=>o.items.every(i=>!Object.hasOwn(i,"unitPrice"))));
  assert.deepEqual((await list("accounts","accounts","all","Completed cable")).orders.map(o=>o.orderNumber),["181"]);
  assert.deepEqual((await list("warehouse","warehouse","collected","ORD-180")).orders.map(o=>o.orderNumber),["180"]);
  assert.equal((await list("warehouse","warehouse","collected","123.45")).orders.length,0);
  assert.deepEqual((await list("accounts","accounts","pending_accounts")).orders.map(o=>o.orderNumber),["173"]);
  assert.equal((await list("warehouse","warehouse","preparing")).orders.length,0);
  assert.equal((await list("warehouse","warehouse","ready")).orders.length,0);
  assert.equal((await list("viewer","accounts","approved")).canAct,false);
  await assert.rejects(list("warehouse","accounts"),/page access required/);
  assert.equal((await decide("accounts","accounts",first)).ok,false);
  assert.equal((await decide("warehouse","warehouse",first)).ok,false);
  assert.equal(await state(181),"legacy");
  assert.equal(await state(179),"legacy");
  assert.equal(await state(171),"not_applicable");
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_order_handoff_private.events")).rows[0].n,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_order_handoff_private.handoffs")).rows[0].n,0);
  assert.deepEqual(await snapshot(),before);
  // Newly approved orders still follow the original real approval/collection sequence.
  const pending=(await list("accounts","accounts","pending_accounts")).orders[0];
  await assert.rejects(db.exec("UPDATE orders SET status='Shipped' WHERE order_number=173"),/Ready for Pickup/);
  assert.equal((await decide("accounts","accounts",pending)).order.state,"preparing");
  const preparing=(await list("warehouse","warehouse","preparing")).orders[0];
  assert.deepEqual((await exact("warehouse","warehouse",173)).orders,[preparing]);
  assert.equal((await decide("warehouse","warehouse",preparing)).order.state,"ready");
  assert.equal((await exact("warehouse","warehouse",173)).orders[0].state,"ready");
  await db.exec("UPDATE orders SET status='Shipped',quantity_received_by_operations=3,quantity_remaining=0 WHERE order_number=173");
  await db.exec("UPDATE orders SET status='Arrived' WHERE order_number=173");
  assert.equal(await state(173),"collected");
  const current=(await list("warehouse","warehouse","collected")).orders.find(o=>o.orderNumber==="173");
  assert.ok(current.collectedAt); assert.ok(current.accountsAt); assert.ok(current.warehouseAt);
  assert.equal(current.historicalDelivery,undefined);
  assert.deepEqual((await exact("warehouse","warehouse",173)).orders,[current]);
  // Paging must include completions from both before and after the cutover,
  // with each order shown exactly once.
  await db.exec(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,unit_price,quantity_requested,quantity_received_by_operations,quantity_remaining,status,sv_approval,issue_description)
    SELECT n,'Request Products','owner','Owner','Page item',1,1,1,0,'Arrived','Approved','Created from proposal: temporary fixture'
    FROM generate_series(200,232) n;`);
  // Insert legacy fixtures with the original guard temporarily disabled only in
  // this isolated database. This models historical rows imported before v1.
  await db.exec(`ALTER TABLE orders DISABLE TRIGGER erp_order_handoff_receive_guard;
    UPDATE orders SET issue_description=NULL WHERE order_number BETWEEN 200 AND 232;
    ALTER TABLE orders ENABLE TRIGGER erp_order_handoff_receive_guard;`);
  // No pagination or broad text search is involved, including for an old number.
  assert.equal((await exact("warehouse","warehouse",180)).orders[0].historicalDelivery,true);
  const page1=await list("warehouse","warehouse","collected");
  assert.equal(page1.orders.length,30); assert.ok(page1.nextCursor);
  const page2=await list("warehouse","warehouse","collected","",page1.nextCursor);
  const numbers=[...page1.orders,...page2.orders].map(o=>o.orderNumber);
  assert.equal(numbers.length,37); assert.equal(new Set(numbers).size,37);
  assert.equal(page2.nextCursor,null);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(db.query("SELECT public.erp_order_handoff_list_v1('accounts','accounts','approved','',NULL)"),/permission denied/);
  await assert.rejects(db.query("SELECT public.erp_order_handoff_exact_v1('accounts','accounts','181')"),/permission denied/);
  await db.exec("RESET ROLE");
  assert.equal((await db.query("SELECT has_function_privilege('service_role','public.erp_order_handoff_exact_v1(text,text,text)','EXECUTE') AS allowed")).rows[0].allowed,true);
 }finally{await db.close();}
});
