import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {warehouseTabOrder} from "../lib/warehouse-preparation-policy.mjs";
import {randomUUID} from "node:crypto";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const read=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
test("partial warehouse quantities, overlapping tabs, atomic bounded receipts, and legacy compatibility",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
   CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
   CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
   CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_number bigint,order_type text,team_member_id text,team_member_name text,
     product_name text,unit_price numeric,quantity_requested numeric,quantity_progress numeric,quantity_edited_by_supervisor numeric,
     quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric,status text,sv_approval text,operations_approval text,rejected_reason text,
     issue_description text,order_receipt jsonb,maintenance_receipt jsonb,person_received_by_operations text,receipt_number text);
   CREATE TABLE stocktaking(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,source_order_id bigint);
   INSERT INTO team_members VALUES ('accounts','Accountant',true),('warehouse','Storekeeper',true),('viewer','Viewer',true),('owner','Owner',true);
   INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,quantity_requested,quantity_progress,quantity_remaining,status,sv_approval)
    VALUES(143,'Request Products','owner','Owner','Motor',10,10,10,'In progress','Approved'),
      (143,'Request Products','owner','Owner','Cable',5,5,5,'In progress','Approved'),
      (143,'Request Products','owner','Owner','Rejected',1,1,1,'In progress','Rejected'),
      (144,'Request Products','owner','Owner','Old ready',3,3,3,'In progress','Approved'),
      (145,'Request Products','owner','Owner','Other',2,2,2,'In progress','Approved'),
      (146,'Withdraw Products','owner','Owner','Withdrawal',-5,-5,-5,'In progress','Approved'),
      (147,'Request Products','owner','Owner','Reapproval',4,4,4,'In progress','Approved');
  `);
  await db.exec(read("2026-12-01-order-accounts-warehouse-handoff-v1.sql"));
  await db.exec(read("2026-12-02-order-handoff-list-pagination-v2.sql"));
  await db.exec(read("2026-12-03-order-handoff-legacy-owner-v1.sql"));
  await db.exec(readFileSync(new URL("../2026-11-24-operations-linked-receipts-v423.sql",import.meta.url),"utf8"));
  await db.exec(`INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
   INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';
   INSERT INTO team_member_page_access SELECT 'viewer',id,true,'view' FROM app_pages WHERE page_key='warehouse-orders';`);
  const call=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const page=(mode,tab)=>call("erp_order_handoff_page_v2",[mode,mode,tab,"",null]);
  const exact=(mode,n)=>call("erp_order_handoff_exact_v1",[mode,mode,String(n)]).then(r=>r.orders[0]);
  const decide=(mode,n,rev)=>call("erp_order_handoff_decide_v1",[mode,mode,String(n),rev]);
  const prepare=(n,rev,qty,actor="warehouse")=>call("erp_order_handoff_prepare_v1",[actor,String(n),rev,qty]);
  const receive=(n,rev,qty)=>call("erp_order_handoff_receive_v2",[String(n),qty,"Operator","R1",null,rev]);
  const status=n=>call("erp_order_handoff_pickup_v2",[[String(n)]]).then(r=>r[String(n)]);
  const has=async(tab,n)=>(await page("warehouse",tab)).orders.some(o=>o.orderNumber===String(n));
  for(const n of [143,144,146,147]) assert.equal((await decide("accounts",n,(await exact("accounts",n)).revision)).ok,true);
  const old=(await exact("warehouse",144));
  assert.equal((await decide("warehouse",144,old.revision)).ok,true);
  const before=(await db.query("SELECT jsonb_agg(to_jsonb(o) ORDER BY id) result FROM orders o")).rows[0].result;
  const migration=read("2026-12-03-warehouse-partial-preparation-v1.sql");
  await db.exec(migration);await db.exec(migration);
  assert.deepEqual((await db.query("SELECT jsonb_agg(to_jsonb(o) ORDER BY id) result FROM orders o")).rows[0].result,before);
  assert.equal((await exact("warehouse",144)).state,"ready");
  assert.equal((await status(144)).managed,false);
  let order=await exact("warehouse",143);
  const [motor,cable]=order.items.map(i=>i.id);
  assert.deepEqual(order.preparationTabs,["preparing"]);
  assert.equal((await decide("warehouse",143,order.revision)).ok,false);
  await assert.rejects(prepare(143,order.revision,{[motor]:1},"viewer"),/Edit access required/);
  for(const qty of [{[motor]:11},{[motor]:-1},{"3":1},{"5":1},{[motor]:1,[cable]:6}]) assert.equal((await prepare(143,order.revision,qty)).ok,false);
  assert.equal((await status(143)).managed,false);
  assert.equal((await prepare(143,order.revision,{[motor]:4})).ok,true);
  assert.equal((await prepare(143,order.revision,{[motor]:1})).ok,false);
  // The actual DB response is sliced by the same function used to open the
  // Warehouse detail. Unselected components must not appear in Ready.
  order=await exact("warehouse",143);
  assert.deepEqual(warehouseTabOrder(order,"preparing").items.map(i=>[i.id,i.qty]),[[motor,6],[cable,5]]);
  assert.deepEqual(warehouseTabOrder(order,"ready").items.map(i=>[i.id,i.qty]),[[motor,4]]);
  assert.equal(warehouseTabOrder(order,"collected").items.length,0);
  assert.ok(await has("preparing",143));assert.ok(await has("ready",143));
  assert.equal((await prepare(143,order.revision,{[cable]:2})).ok,true);
  assert.ok(await has("preparing",143));assert.ok(await has("ready",143));assert.equal(await has("collected",143),false);
  assert.equal((await page("warehouse","preparing")).orders.find(o=>o.orderNumber==="143").state,"preparing");
  order=await exact("warehouse",143);
  assert.deepEqual(order.items.map(i=>[i.toPrepareQty,i.readyQty,i.collectedQty]),[[6,4,0],[3,2,0]]);
  assert.equal((await exact("accounts",143)).state,"ready");
  const pickup=await status(143);assert.deepEqual(pickup.readyById,{[motor]:4,[cable]:2});
  await assert.rejects(receive(143,pickup.revision,{[motor]:5}),/exceeds/);
  await assert.rejects(receive(143,pickup.revision,{[motor]:1,[cable]:3}),/exceeds/);
  await assert.rejects(db.exec("UPDATE orders SET quantity_received_by_operations=1,status='Shipped' WHERE id=1"),/Warehouse-ready/);
  assert.equal((await receive(143,pickup.revision,{[motor]:3})).success,true);
  await assert.rejects(receive(143,pickup.revision,{[motor]:1}),/changed/);
  order=await exact("warehouse",143);
  assert.deepEqual(order.items.map(i=>[i.toPrepareQty,i.readyQty,i.collectedQty]),[[6,1,3],[3,2,0]]);
  assert.ok(await has("preparing",143));assert.ok(await has("ready",143));assert.ok(await has("collected",143));
  assert.equal((await db.query("SELECT status FROM orders WHERE id=2")).rows[0].status,"In progress");
  // A delivered legacy receipt keeps its own original identity and a later
  // physical receipt gets a separate stock-source row; no extra ready units.
  await db.exec("UPDATE orders SET status='Arrived' WHERE id=1");
  order=await exact("warehouse",143);
  const split=await receive(143,order.revision,{[motor]:1});
  assert.equal(split.newRowIds.length,1);
  const nextId=String(split.newRowIds[0]);
  order=await exact("warehouse",143);
  const oldPart=order.items.find(i=>i.id===motor),nextPart=order.items.find(i=>i.id===nextId);
  assert.deepEqual([oldPart.requestedQty,oldPart.readyQty,oldPart.collectedQty],[3,0,3]);
  assert.deepEqual([nextPart.requestedQty,nextPart.toPrepareQty,nextPart.readyQty,nextPart.collectedQty],[7,6,0,1]);
  assert.equal((await prepare(143,order.revision,{[cable]:3})).ok,true);
  order=await exact("warehouse",143);
  assert.deepEqual(warehouseTabOrder(order,"preparing").items.map(i=>[i.id,i.qty]),[[nextId,6]]);
  assert.deepEqual(warehouseTabOrder(order,"ready").items.map(i=>[i.id,i.qty]),[[cable,5]]);
  assert.equal((await prepare(143,order.revision,{[nextId]:6})).ok,true);
  order=await exact("warehouse",143);
  assert.equal(warehouseTabOrder(order,"preparing").items.length,0);
  assert.equal(await has("preparing",143),false);assert.ok(await has("ready",143));
  assert.deepEqual(warehouseTabOrder(order,"ready").items.map(i=>[i.id,i.qty]),[[cable,5],[nextId,6]]);
  await receive(143,order.revision,{[nextId]:6,[cable]:5});
  assert.equal((await status(143)).state,"collected");
  assert.equal(await has("ready",143),false);assert.equal(await has("preparing",143),false);assert.ok(await has("collected",143));
  // Signed quantities of withdrawals use absolute input, negative stored movement.
  order=await exact("warehouse",146);
  const withdrawId=order.items[0].id;
  await prepare(146,order.revision,{[withdrawId]:2});
  order=await exact("warehouse",146);
  await receive(146,order.revision,{[withdrawId]:2});
  assert.equal((await db.query("SELECT quantity_received_by_operations::int qty FROM orders WHERE order_number=146")).rows[0].qty,-2);
  assert.equal((await status(146)).state,"preparing");
  assert.equal((await status(146)).completeBeforeDelivery,true);
  await assert.rejects(db.exec("UPDATE orders SET status='Arrived' WHERE order_number=146"),/Finish receiving all units/);
  order=await exact("warehouse",146);
  await prepare(146,order.revision,{[withdrawId]:3});
  order=await exact("warehouse",146);
  await receive(146,order.revision,{[withdrawId]:3});
  await db.exec("UPDATE orders SET status='Arrived' WHERE order_number=146");
  assert.equal((await status(146)).state,"collected");

  order=await exact("warehouse",147);
  await prepare(147,order.revision,{[order.items[0].id]:2});
  await db.exec("UPDATE orders SET quantity_requested=6 WHERE order_number=147");
  assert.equal((await status(147)).state,"pending_accounts");
  assert.equal((await status(147)).managed,false);
  await db.exec("UPDATE orders SET status='Shipped',quantity_received_by_operations=3 WHERE order_number=144");
  assert.equal((await status(144)).state,"collected"); // pre-existing whole-order approval stays valid
  const pickupMigration=read("2026-12-09-operations-pickup-evidence-v1.sql");
  await db.exec(pickupMigration); await db.exec(pickupMigration);
  const photos=[{name:"warehouse.jpg",url:"https://storage.example/operations-pickup-receipts/00000000-0000-0000-0000-000000000001.jpg"}];
  const confirm=(id,mode,number,ids,qty,previous,notes,files=photos,revision=null,legacy=false)=>
    call("erp_operations_pickup_evidence_v1",[id,"ops","Operator",String(number),mode,ids,qty,previous,notes,files,revision,legacy]);
  const evidence=(ids,include)=>call("erp_operations_pickup_history_v1",[ids,include]);
  await db.exec(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,quantity_requested,quantity_progress,
    quantity_received_by_operations,quantity_remaining,status,sv_approval,issue_description,order_receipt)
    VALUES(201,'Request Products','owner','Owner','Legacy A',5,5,0,5,'In progress','Approved','Created from Proposal: A','[{"name":"historic"}]'),
          (201,'Request Products','owner','Owner','Legacy B',3,3,0,3,'In progress','Approved','Created from Proposal: A',null),
          (202,'Request Products','owner','Owner','Old shipped',5,5,2,3,'Shipped','Approved','Created from Proposal: A',null),
          (203,'Request Products','owner','Owner','Already delivered',5,5,2,3,'Arrived','Approved','Created from Proposal: A','[{"name":"old-delivery"}]'),
          (204,'Request Products','owner','Owner','Prepared A',5,5,0,5,'In progress','Approved',null,null),
          (204,'Request Products','owner','Owner','Prepared B',5,5,0,5,'In progress','Approved',null,null)`);
  const idsFor=async n=>(await db.query("SELECT id::text FROM orders o WHERE order_number=$1 ORDER BY o.id",[n])).rows.map(x=>x.id);
  const [a,b]=await idsFor(201), [c]=await idsFor(202), [d]=await idsFor(203), [pa,pb]=await idsFor(204);
  const request=randomUUID();
  await assert.rejects(confirm(request,"initial",201,[a,b],{[a]:2,[b]:0},{[a]:0,[b]:0},{[a]:"broken"},[]),/photos are required/);
  await assert.rejects(confirm(request,"initial",201,[a,b],{[a]:2,[b]:4},{[a]:0,[b]:0},{[a]:"broken"}),/exceeds/);
  assert.equal((await db.query("SELECT quantity_received_by_operations::int q FROM orders WHERE id=$1",[a])).rows[0].q,0);
  await assert.rejects(confirm(request,"initial",201,[a,b],{[a]:2,[b]:0},{[a]:0,[b]:0},{[c]:"wrong order"}),/Invalid component issue/);
  const receipt=()=>confirm(request,"initial",201,[a,b],{[a]:2,[b]:0},{[a]:0,[b]:0},{[a]:"كسر", [b]:"not included"});
  assert.equal((await receipt()).receivedCount,1);
  assert.equal((await receipt()).alreadyCommitted,true);
  assert.equal((await db.query("SELECT quantity_received_by_operations::int q FROM orders WHERE id=$1",[a])).rows[0].q,2);
  assert.equal((await evidence([a],false)).length,1);
  assert.deepEqual((await evidence([a],false))[0].notes,{[a]:"كسر"});
  assert.deepEqual((await evidence([a],false))[0].photos,[]);
  assert.deepEqual((await evidence([b],true))[0].notes,{[b]:"not included"});
  assert.deepEqual((await evidence([a],true))[0].photos,photos);
  assert.deepEqual(await evidence([c],true),[]);
  await assert.rejects(confirm(randomUUID(),"remaining",202,[c],{[c]:1},{[c]:1},{}),/quantities changed/);
  assert.equal((await confirm(randomUUID(),"remaining",202,[c],{[c]:1},{[c]:2},{})).success,true);
  assert.equal((await confirm(randomUUID(),"remaining",203,[d],{[d]:1},{[d]:2},{[d]:"new batch"})).success,true);
  const [,dNext]=await idsFor(203);
  assert.deepEqual(await evidence([d],true),[]);
  assert.equal((await evidence([dNext],true))[0].notes[dNext],"new batch");
  assert.deepEqual((await db.query("SELECT order_receipt AS r FROM orders WHERE id=$1",[d])).rows[0].r,[{name:"old-delivery"}]);
  await decide("accounts",204,(await exact("accounts",204)).revision);
  await prepare(204,(await exact("warehouse",204)).revision,{[pa]:4,[pb]:2});
  let rev=(await status(204)).revision;
  await assert.rejects(confirm(randomUUID(),"prepared",204,[pa,pb],{[pa]:5},{},{[pb]:"missing"},photos,rev),/exceeds/);
  assert.deepEqual(await evidence([pa,pb],true),[]);
  assert.equal((await confirm(randomUUID(),"prepared",204,[pa,pb],{[pa]:2},{},{[pb]:"missing"},photos,rev)).success,true);
  assert.equal((await evidence([pb],true))[0].notes[pb],"missing");
  await db.exec(`UPDATE orders SET status='Arrived' WHERE id=${pa}`);
  rev=(await status(204)).revision;
  assert.equal((await confirm(randomUUID(),"prepared",204,[pa,pb],{[pa]:1,[pb]:1},{},{[pa]:"split note",[pb]:"same row"},photos,rev)).success,true);
  const [, ,newPrepared]=await idsFor(204);
  assert.equal((await evidence([newPrepared],false))[0].notes[newPrepared],"split note");
  assert.equal((await evidence([pb],false))[0].notes[pb],"same row");
  assert.equal((await evidence([pa],false)).some(row=>row.notes?.[pa]==="split note"),false);
  await db.exec("SET ROLE service_role");
  assert.equal((await evidence([newPrepared],true)).length,1);
  await db.exec("RESET ROLE");
  await db.exec("SET ROLE authenticated");
  await assert.rejects(call("erp_order_handoff_prepare_v1",["warehouse","143","0".repeat(32),{1:1}]),/permission denied/);
  await assert.rejects(evidence([a],true),/permission denied/);
  await db.exec("RESET ROLE");
 }finally{await db.close();}
});
