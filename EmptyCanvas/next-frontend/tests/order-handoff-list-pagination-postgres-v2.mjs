import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const read = name => readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
test("both role queues page sparse historical orders from newest to oldest without skipping or duplicating groups",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
   CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
   CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
   CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     order_number bigint,order_type text,team_member_id text,team_member_name text,product_name text,product_url text,reason text,
     priority_level text,unit_price numeric,quantity_requested numeric,quantity_edited_by_supervisor numeric,quantity_progress numeric,
     quantity_received_by_operations numeric,quantity_remaining numeric,status text,sv_approval text,operations_approval text,
     rejected_reason text,issue_description text,order_receipt jsonb,person_received_by_operations text);
   INSERT INTO team_members VALUES ('accounts','Accountant',true),('warehouse','Storekeeper',true),('owner','Owner',true),('viewer','Viewer',true);
   INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,unit_price,quantity_requested,quantity_received_by_operations,quantity_remaining,status,sv_approval)
     SELECT n,'Request Products','owner','Owner','Component '||n,19,2,
       CASE WHEN n BETWEEN 151 AND 174 THEN 1 ELSE 2 END,
       CASE WHEN n BETWEEN 151 AND 174 THEN 1 ELSE 0 END,'Arrived','Approved'
     FROM generate_series(101,180) n;
   INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,unit_price,quantity_requested,quantity_received_by_operations,quantity_remaining,status,sv_approval)
     VALUES(179,'Request Products','owner','Owner','Second component',23,1,1,0,'Delivered','Approved'),
     (99,'Request Maintenance','owner','Owner','Maintenance',1,1,1,0,'Arrived','Approved'),
     (98,'Request Products','owner','Owner','Archive',1,1,1,0,'Archived','Approved'),
     (97,'Request Products','owner','Owner','Pending',1,1,0,1,'In progress','Approved'),
     (96,'Request Products','owner','Owner','Invalid mixed',1,1,1,0,'Arrived','Approved'),
     (96,'Request Products','viewer','Viewer','Invalid mixed second',1,1,1,0,'Arrived','Approved');
   INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,quantity_requested,quantity_received_by_operations,quantity_remaining,status,sv_approval,issue_description)
     VALUES(95,'Request Products','owner','Owner','Proposal',1,1,0,'Arrived','Approved','Created from proposal: P1');`);
  await db.exec(read("2026-12-01-order-accounts-warehouse-handoff-v1.sql"));
  await db.exec(`INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
   INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';
   INSERT INTO team_member_page_access SELECT 'viewer',id,true,'view' FROM app_pages WHERE page_key='accounts-orders';`);
  const call=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const page=(actor,mode,tab,cursor=null,query="")=>call("erp_order_handoff_page_v2",[actor,mode,tab,query,cursor]);
  const snapshot=async()=>(await db.query("SELECT jsonb_agg(to_jsonb(o) ORDER BY id) AS rows FROM orders o")).rows[0].rows;
  const before=await snapshot();
  // Reproduce a database which still has the original list: no legacy history.
  assert.equal((await call("erp_order_handoff_list_v1",["warehouse","warehouse","collected","",null])).orders.length,0);
  await db.exec(read("2026-12-02-order-handoff-list-pagination-v2.sql"));
  await db.exec(read("2026-12-02-order-handoff-list-pagination-v2.sql"));
  for(const [actor,mode,tab] of [["accounts","accounts","approved"],["warehouse","warehouse","collected"]]){
    const one=await page(actor,mode,tab);
    assert.deepEqual(one.orders.map(o=>Number(o.orderNumber)),[180,179,178,177,176,175]);
    assert.equal(one.nextCursor,151); // last scanned number, not last visible
    assert.equal(one.orders[1].items.length,2);
    assert.equal(one.orders[1].historicalDelivery,true);
    const two=await page(actor,mode,tab,one.nextCursor);
    assert.equal(two.orders.length,30);
    assert.equal(two.nextCursor,121);
    const three=await page(actor,mode,tab,two.nextCursor);
    assert.equal(three.nextCursor,null);
    const all=[...one.orders,...two.orders,...three.orders];
    const expected=[180,179,178,177,176,175,...Array.from({length:50},(_,i)=>150-i)];
    assert.deepEqual(all.map(o=>Number(o.orderNumber)),expected);
    assert.ok(all.every(o=>o.state==="collected"&&o.historicalDelivery));
    assert.deepEqual((await page(actor,mode,tab,null,"ORD-101")).orders.map(o=>o.orderNumber),["101"]);
    const exact=await call("erp_order_handoff_exact_v1",[actor,mode,"101"]);
    assert.deepEqual(exact.orders,[all.at(-1)]);
    if(mode==="warehouse") assert.ok(all.every(o=>o.items.every(i=>!Object.hasOwn(i,"unitPrice"))));
  }
  assert.equal((await page("viewer","accounts","approved")).canAct,false);
  assert.deepEqual((await page("accounts","accounts","pending_accounts")).orders.map(o=>o.orderNumber),["97"]);
  assert.equal((await page("warehouse","warehouse","preparing")).nextCursor,null);
  await assert.rejects(page("warehouse","accounts","approved"),/page access required/);
  await assert.rejects(page("accounts","accounts","approved",0),/Invalid order filter/);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(page("accounts","accounts","approved"),/permission denied/);
  await assert.rejects(call("erp_order_handoff_exact_v1",["accounts","accounts","101"]),/permission denied/);
  await db.exec("RESET ROLE");
  assert.equal((await db.query("SELECT has_function_privilege('service_role','public.erp_order_handoff_page_v2(text,text,text,text,bigint)','EXECUTE') AS allowed")).rows[0].allowed,true);
  assert.deepEqual(await snapshot(),before);
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_order_handoff_private.handoffs")).rows[0].n,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_order_handoff_private.events")).rows[0].n,0);
 }finally{await db.close();}
});
