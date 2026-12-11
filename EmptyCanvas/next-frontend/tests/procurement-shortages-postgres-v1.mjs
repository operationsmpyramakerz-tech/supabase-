import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const read = name => readFileSync(new URL("../sql/" + name, import.meta.url), "utf8");
test("one authorized referral per approval, only live shortages, durable scoped notices", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
      CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
      CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
      CREATE TABLE team_member_sv_schools(team_member_id text,visible_team_member_id text);
      CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,order_type text,team_member_id text,team_member_name text,
        product_name text,product_id text,customize_id text,product_url text,unit_price numeric,quantity_requested numeric,quantity_progress numeric,
        quantity_edited_by_supervisor numeric,quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric,status text,
        sv_approval text,operations_approval text,rejected_reason text,issue_description text,order_receipt jsonb,maintenance_receipt jsonb,person_received_by_operations text,receipt_number text);
      CREATE TABLE stocktaking(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,source_order_id bigint);
      INSERT INTO team_members VALUES ('accounts','Accountant',true),('warehouse','Storekeeper',true),('buyer','Buyer',true),
        ('inactive','Old buyer',false),('other','Unrelated',true),('viewer','Warehouse viewer',true),('owner','Order owner',true);
      INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,product_id,customize_id,product_url,
        quantity_requested,quantity_progress,quantity_remaining,status,sv_approval)
      VALUES(190,'Request Products','owner','Order owner','Belt','B','B-002','https://example.com/belt',10,10,10,'In progress','Approved'),
        (190,'Request Products','owner','Order owner','Ready cardboard','C','C-001',null,2,2,2,'In progress','Approved'),
        (190,'Request Products','owner','Order owner','Zero prepared component','Z','Z-003',null,3.5,3.5,3.5,'In progress','Approved'),
        (190,'Request Products','owner','Order owner','Rejected component','X',null,null,1,1,1,'In progress','Rejected'),
        (191,'Withdraw Products','owner','Order owner','Return',null,null,null,-2,-2,-2,'In progress','Approved'),
        (192,'Request Products','owner','Order owner','Unreferred',null,null,null,2,2,2,'In progress','Approved'),
        (193,'Request Products','owner','Order owner','Duplicate no stock',null,null,null,2,2,2,'In progress','Approved'),
        (193,'Request Products','owner','Order owner','Duplicate no stock',null,null,null,4,4,4,'In progress','Approved');`);
    for (const migration of ["2026-11-18-order-supervision-notifications-v464.sql", "2026-12-01-order-accounts-warehouse-handoff-v1.sql",
      "2026-12-02-order-handoff-list-pagination-v2.sql", "2026-12-03-order-handoff-legacy-owner-v1.sql", "2026-12-03-warehouse-partial-preparation-v1.sql", "2026-12-02-order-handoff-exact-read-v1.sql"]) {
      await db.exec(read(migration));
    }
    await db.exec(readFileSync(new URL("../2026-11-24-operations-linked-receipts-v423.sql", import.meta.url), "utf8"));
    const migration = read("2026-12-10-procurement-shortages-v1.sql");
    await db.exec(migration); await db.exec(migration);
    const grant = (member,page,level) => db.query("INSERT INTO team_member_page_access SELECT $1,id,true,$3 FROM app_pages WHERE page_key=$2",[member,page,level]);
    await grant("accounts","accounts-orders","edit");
    await grant("warehouse","warehouse-orders","edit");
    await grant("viewer","warehouse-orders","view");
    const call = async (fn, args) => (await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
    const exact = (mode,n) => call("erp_order_handoff_exact_v1",[mode,mode,String(n)]).then(r=>r.orders[0]);
    const warehouse = n => exact("warehouse",n);
    const prepare = (n,rev,qty) => call("erp_order_handoff_prepare_v1",["warehouse",String(n),rev,qty]);
    const send = (n,rev,by="warehouse") => call("erp_procurement_send_shortages_v1",[by,String(n),rev]);
    const status = n => call("erp_procurement_referral_status_v1",["warehouse",String(n)]);
    const list = (by="buyer",n=null,cursor=null) => call("erp_procurement_orders_v1",[by,n,cursor]);
    for(const n of [190,191,192,193]) {
      assert.equal((await call("erp_order_handoff_decide_v1",["accounts","accounts",String(n),(await exact("accounts",n)).revision])).ok,true);
    }
    const base = await warehouse(190);
    const [belt,cardboard,none] = base.items.map(x=>x.id);
    assert.equal((await prepare(190,base.revision,{[belt]:4,[cardboard]:2})).ok,true);
    const partial = await warehouse(190);
    assert.deepEqual(await status(190),{});
    await assert.rejects(send(190,partial.revision,"viewer"),/Warehouse edit access required/);
    assert.equal((await send(190,base.revision)).ok,false);
    assert.equal((await send(191,(await warehouse(191)).revision)).ok,false);
    await assert.rejects(send(190,partial.revision),/at least one active team member/);
    assert.deepEqual(await status(190),{});
    await grant("buyer","procurement-orders","view");
    await grant("inactive","procurement-orders","edit");
    await assert.rejects(list("other"),/Procurement Orders access required/);
    await assert.rejects(list("inactive"),/Procurement Orders access required/);
    assert.deepEqual((await list()).orders,[]);
    const sent = await send(190,partial.revision);
    assert.equal(sent.ok,true);
    assert.equal((await send(190,partial.revision)).alreadySent,true);
    assert.equal((await status(190)).sentAt,sent.sentAt);
    assert.equal((await warehouse(190)).revision,partial.revision);
    assert.deepEqual((await list("buyer","190")).orders[0].items.map(i=>[i.name,i.code,i.qty]),
      [["Belt","B-002",6],["Zero prepared component","Z-003",3.5]]);
    assert.deepEqual((await list("buyer","192")).orders,[]);

    const deliveries = await db.query("SELECT * FROM public.erp_procurement_claim_notices_v1($1,20)",[sent.referralId]);
    assert.equal(deliveries.rows.length,1);
    const notice = deliveries.rows[0];
    assert.equal(notice.recipient_id,"buyer");
    assert.equal(notice.email_done,true);
    assert.equal(notice.url,"/next/procurement-orders?number=190");
    assert.equal((await db.query("SELECT * FROM public.erp_procurement_claim_notices_v1($1,20)",[sent.referralId])).rows.length,0);
    const current = () => call("erp_procurement_notice_current_v1",[notice.id,notice.lease_token]);
    assert.equal(await current(),true);
    await db.exec("UPDATE team_member_page_access SET is_enabled=false WHERE team_member_id='buyer'");
    assert.equal(await current(),false);
    await db.exec("UPDATE team_member_page_access SET is_enabled=true WHERE team_member_id='buyer'");
    assert.equal(await current(),true);

    const receive = (n,rev,qty) => call("erp_order_handoff_receive_v2",[String(n),qty,"Operator","R1",null,rev]);
    await receive(190,partial.revision,{[belt]:3});
    await db.query("UPDATE orders SET status='Arrived' WHERE id=$1",[belt]);
    const split = await receive(190,(await warehouse(190)).revision,{[belt]:1});
    assert.equal(split.newRowIds.length,1);
    const nextBelt = String(split.newRowIds[0]);
    assert.deepEqual((await list()).orders[0].items.map(i=>[i.name,i.qty]),[["Belt",6],["Zero prepared component",3.5]]);
    await prepare(190,(await warehouse(190)).revision,{[nextBelt]:2,[none]:3.5});
    assert.deepEqual((await list()).orders[0].items.map(i=>[i.name,i.qty]),[["Belt",4]]);
    await prepare(190,(await warehouse(190)).revision,{[nextBelt]:4});
    assert.deepEqual((await list()).orders,[]);
    assert.equal(await current(),false);
    assert.equal((await send(190,(await warehouse(190)).revision)).ok,false);

    assert.equal((await send(193,(await warehouse(193)).revision)).ok,true);
    assert.deepEqual((await list()).orders[0].items.map(i=>[i.name,i.qty]),[["Duplicate no stock",6]]);
    await db.exec("UPDATE orders SET sv_approval='Rejected' WHERE order_number=193");
    assert.deepEqual((await list()).orders,[]);
    assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.erp_procurement_orders_v1(text,text,bigint)','EXECUTE') AS allowed")).rows[0].allowed,false);

    const statusMigration = read("2026-12-10-procurement-order-status-v1.sql");
    await db.exec(statusMigration);
    await db.exec(statusMigration);
    const statuses = (by="buyer",tab="not_started",mode="procurement",n=null,cursor=null) =>
      call("erp_procurement_orders_v2",[by,mode,tab,n,cursor]);
    const move = (by,order,step) =>
      call("erp_procurement_transition_v1",[by,order.referralId,step,order.revision]);
    assert.deepEqual((await statuses("buyer","delivered")).orders,[]); // ordinary preparation is not a purchase
    await db.exec("INSERT INTO team_members VALUES ('purchaser','Purchasing editor',true)");
    await grant("purchaser","procurement-orders","edit");
    await send(192,(await warehouse(192)).revision);
    const beforePrep=(await statuses()).orders[0];
    assert.equal(beforePrep.state,"not_started");
    assert.equal(beforePrep.items[0].qty,2);
    assert.equal((await statuses()).canPurchase,false);
    assert.equal((await statuses("purchaser")).canPurchase,true);
    await assert.rejects(move("buyer",beforePrep,"purchase"),/Procurement edit access required/);
    await assert.rejects(move("purchaser",beforePrep,"receive"),/Warehouse edit access required/);
    assert.equal((await move("warehouse",beforePrep,"receive")).ok,false);
    const displayMigration = read("2026-12-10-procurement-requester-display-v1.sql");
    await db.exec(displayMigration); await db.exec(displayMigration);
    const named=(await statuses()).orders[0];
    assert.equal(named.requesterName,"Order owner");
    assert.equal(named.revision,beforePrep.revision); // cosmetic metadata is not a status revision
    assert.deepEqual(Object.keys(named).sort(), [...Object.keys(beforePrep),"requesterName"].sort());

    const held=await warehouse(192);
    const id=held.items[0].id;
    assert.equal((await prepare(192,held.revision,{[id]:1})).ok,true);
    assert.equal((await move("purchaser",beforePrep,"purchase")).ok,false); // stale snapshot
    const left=(await statuses()).orders[0];
    assert.equal(left.items[0].qty,1);
    const revisionBefore=(await warehouse(192)).revision;
    assert.deepEqual(await move("purchaser",left,"purchase"),{ok:true,state:"purchased"});
    assert.equal((await warehouse(192)).revision,revisionBefore);
    assert.equal((await move("purchaser",left,"purchase")).ok,false); // no double purchase
    assert.deepEqual((await statuses()).orders,[]);
    await assert.rejects(statuses("viewer","purchased","warehouse"),/Warehouse edit access required/);
    const warehouseQueue=await statuses("warehouse","purchased","warehouse");
    assert.equal(warehouseQueue.canReceive,true);
    assert.equal(warehouseQueue.canPurchase,false);
    const bought=warehouseQueue.orders[0];
    assert.equal(bought.items[0].qty,1);
    assert.ok(bought.purchasedAt);
    await assert.rejects(statuses("warehouse","delivered","warehouse"),/Invalid Warehouse receipt filter/);
    assert.equal((await prepare(192,(await warehouse(192)).revision,{[id]:1})).ok,true);
    assert.equal((await statuses("warehouse","purchased","warehouse")).orders[0].items[0].qty,1);
    const afterPrepare=(await warehouse(192)).revision;
    assert.deepEqual(await move("warehouse",bought,"receive"),{ok:true,state:"delivered"});
    assert.equal((await warehouse(192)).revision,afterPrepare);
    assert.equal((await move("warehouse",bought,"receive")).ok,false);
    assert.deepEqual((await statuses("warehouse","purchased","warehouse")).orders,[]);
    const delivered=(await statuses("buyer","delivered")).orders[0];
    assert.equal(delivered.state,"delivered");
    assert.equal(delivered.items[0].qty,1);
    assert.ok(delivered.receivedAt);
    assert.equal(delivered.requesterName,"Order owner");
    await db.exec("UPDATE team_members SET name='Renamed owner' WHERE id='owner'");
    assert.equal((await statuses("buyer","delivered")).orders[0].requesterName,"Order owner");
    assert.equal((await statuses("buyer","any","procurement","192")).orders[0].referralId,delivered.referralId);
    assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.erp_procurement_transition_v1(text,bigint,text,text)','EXECUTE') AS allowed")).rows[0].allowed,false);

    await db.exec("UPDATE orders SET unit_price=9 WHERE order_number=192");
    const partialMigration=read("2026-12-10-procurement-partial-purchase-v1.sql");
    await db.exec(partialMigration);await db.exec(partialMigration);
    await db.exec(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,product_id,customize_id,
      quantity_requested,quantity_progress,quantity_remaining,status,sv_approval,unit_price) VALUES
      (194,'Request Products','owner','Owner','Partial belt','Y','Y1',7.5,7.5,7.5,'In progress','Approved',28.75),
      (194,'Request Products','owner','Owner','Small box','X','X1',2,2,2,'In progress','Approved',0)`);
    await call("erp_order_handoff_decide_v1",["accounts","accounts","194",(await exact("accounts",194)).revision]);
    assert.equal((await send(194,(await warehouse(194)).revision)).ok,true);
    const panel = (person,mode,state,number="194",referral=null) =>
      call("erp_procurement_orders_v3",[person,mode,state,number,null,referral]).then(r=>r.orders[0]);
    const panels = state => panel("buyer","procurement",state);
    const change = (person,o,action,quantities=null)=>call("erp_procurement_component_transition_v1",[person,o.referralId,action,o.revision,quantities]);
    const pricingMigration=read("2026-12-10-procurement-pricing-history-v1.sql");
    await db.exec(pricingMigration);await db.exec(pricingMigration);
    const pricing = (who,o) => call("erp_procurement_prices_v1",[who,o.referralId,o.state,o.revision]);
    const history = (who,o) => call("erp_procurement_history_v1",[who,o.referralId]);
    const legacy=await panel("buyer","procurement","delivered","192");
    assert.deepEqual((await history("buyer",legacy)).events.map(e=>e.action),
      ["procurement_referred","procurement_purchased","procurement_received"]);
    assert.deepEqual(await pricing("buyer",legacy),{prices:{}}); // a later price does not fill an old order
    const initialPartial=await panels("not_started");
    const [y,x]=initialPartial.items.map(i=>i.id);
    assert.deepEqual(await pricing("buyer",initialPartial),{prices:{[y]:28.75,[x]:0}});
    assert.deepEqual((await history("buyer",initialPartial)).events.map(e=>e.actor),["Storekeeper"]);
    await assert.rejects(pricing("warehouse",initialPartial),/Procurement Orders access required/);
    await assert.rejects(history("other",initialPartial),/Procurement Orders access required/);
    assert.equal(await pricing("buyer",{...initialPartial,referralId:"999"}),null);
    assert.equal(await pricing("buyer",{...initialPartial,revision:"00000000000000000000000000000000"}),null);
    assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.erp_procurement_prices_v1(text,bigint,text,text)','EXECUTE') allowed")).rows[0].allowed,false);
    assert.deepEqual(initialPartial.items.map(i=>i.qty),[7.5,2]);
    await assert.rejects(change("buyer",initialPartial,"purchase",{[y]:1}),/Procurement edit access required/);
    assert.equal((await change("purchaser",initialPartial,"purchase",{[y]:8})).ok,false);
    assert.equal((await change("purchaser",initialPartial,"purchase",{[y]:1,[x]:3})).ok,false);
    assert.deepEqual(await change("purchaser",initialPartial,"purchase",{[y]:2.5}),{ok:true,state:"purchased",hasRemaining:true});
    assert.equal((await change("purchaser",initialPartial,"purchase",{[y]:1})).ok,false);
    assert.deepEqual((await panels("not_started")).items.map(i=>i.qty),[5,2]);
    assert.deepEqual((await panels("purchased")).items.map(i=>i.qty),[2.5]);
    const oldList=(await statuses("buyer","not_started","procurement","194")).orders[0];
    await assert.rejects(move("purchaser",oldList,"purchase"),/Status changed/);
    const warehousePanel=await panel("warehouse","warehouse","purchased");
    assert.equal(warehousePanel.items[0].qty,2.5);
    assert.equal(await panel("buyer","procurement","purchased","194","999"),undefined);
    assert.deepEqual(await change("warehouse",warehousePanel,"receive"),{ok:true,state:"delivered"});
    assert.deepEqual((await panels("delivered")).items.map(i=>i.qty),[2.5]);
    assert.equal(await panels("purchased"),undefined);
    assert.deepEqual((await panels("not_started")).items.map(i=>i.qty),[5,2]);
    const leftPartial=await panels("not_started");
    assert.deepEqual(await change("purchaser",leftPartial,"purchase",{[y]:5,[x]:2}),{ok:true,state:"purchased",hasRemaining:false});
    assert.equal(await panels("not_started"),undefined);
    assert.deepEqual((await panels("purchased")).items.map(i=>i.qty),[5,2]);
    assert.deepEqual(await change("warehouse",await panel("warehouse","warehouse","purchased"),"receive"),{ok:true,state:"delivered"});
    assert.deepEqual((await panels("delivered")).items.map(i=>i.qty),[7.5,2]);
    const final=await panels("delivered");
    assert.deepEqual(await pricing("buyer",final),{prices:{[y]:28.75,[x]:0}});
    await db.exec("UPDATE orders SET unit_price=999 WHERE order_number=194");
    assert.deepEqual(await pricing("buyer",final),{prices:{[y]:28.75,[x]:0}});
    // A merged order line with conflicting approved prices is deliberately unpriced.
    await db.exec(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,product_id,
      quantity_requested,quantity_progress,quantity_remaining,status,sv_approval,unit_price) VALUES
      (195,'Request Products','owner','Owner','Mixed-priced bolts','bolt',1,1,1,'In progress','Approved',10),
      (195,'Request Products','owner','Owner','Mixed-priced bolts','bolt',1,1,1,'In progress','Approved',20)`);
    await call("erp_order_handoff_decide_v1",["accounts","accounts","195",(await exact("accounts",195)).revision]);
    await send(195,(await warehouse(195)).revision);
    const mixed=await panel("buyer","procurement","not_started","195");
    assert.equal(mixed.items.length,1);
    assert.equal(mixed.items[0].qty,2);
    assert.deepEqual(await pricing("buyer",mixed),{prices:{}});
    const creatorMigration=read("2026-12-10-order-handoff-creator-v1.sql");
    await db.exec(creatorMigration);await db.exec(creatorMigration);
    const creator=(actor,mode,number=null,referral=null,tab=null)=>call("erp_order_handoff_creator_v1",[actor,mode,number,referral,tab]);
    assert.equal(await creator("accounts","accounts","195"),"owner");
    assert.equal(await creator("warehouse","warehouse","195"),"owner");
    assert.equal(await creator("warehouse","warehouse","999"),null);
    await assert.rejects(creator("buyer","warehouse","195"),/page access required/i);
    assert.equal(await creator("buyer","procurement",null,final.referralId,"delivered"),"owner");
    assert.equal(await creator("buyer","procurement",null,mixed.referralId,"not_started"),"owner");
    assert.equal(await creator("buyer","procurement",null,mixed.referralId,"delivered"),null);
    assert.equal(await creator("buyer","procurement",null,"999","not_started"),null);
    await assert.rejects(creator("warehouse","procurement",null,final.referralId,"delivered"),/Procurement Orders access required/);
    await assert.rejects(creator("viewer","receiving",null,final.referralId,"purchased"),/Warehouse edit access required/);
    assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.erp_order_handoff_creator_v1(text,text,text,bigint,text)','EXECUTE') allowed")).rows[0].allowed,false);
    const actual=(await history("buyer",final)).events;
    assert.deepEqual(actual.map(e=>e.action),["procurement_referred","procurement_purchased","procurement_received","procurement_purchased","procurement_received"]);
    assert.deepEqual(actual.map(e=>e.actor),["Storekeeper","Purchasing editor","Storekeeper","Purchasing editor","Storekeeper"]);
    await db.exec(pricingMigration);
    assert.deepEqual((await history("buyer",final)).events,actual);
    assert.equal((await panel("buyer","procurement","delivered","192")).state,"delivered"); // old status data untouched


    const integrated=read("2026-12-10-procurement-receive-on-ready-v1.sql");
    await db.exec(integrated);await db.exec(integrated);
    const ready=(order,qty,actor="warehouse")=>call("erp_order_handoff_prepare_with_procurement_v1",[actor,order.orderNumber,order.revision,qty]);
    await db.exec(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,product_id,customize_id,product_url,
      quantity_requested,quantity_progress,quantity_remaining,status,sv_approval,unit_price) VALUES
      (196,'Request Products','owner','Owner','Sourced wire','wire','W-1','https://example.com/wire',5,5,5,'In progress','Approved',2),
      (196,'Request Products','owner','Owner','Sourced wire','other-wire','W-2','https://example.com/other',3,3,3,'In progress','Approved',3),
      (197,'Request Products','owner','Owner','Legacy purchased','LP',null,null,4,4,4,'In progress','Approved',6),
      (198,'Request Products','owner','Owner','No referral','NR',null,null,2,2,2,'In progress','Approved',6),
      (199,'Request Products','owner','Owner','Split wire','split','S-1','https://example.com/split',6,6,6,'In progress','Approved',2)`);
    for (const n of [196,197,198,199]) {
      assert.equal((await call("erp_order_handoff_decide_v1",["accounts","accounts",String(n),(await exact("accounts",n)).revision])).ok,true);
      if (n!==198) assert.equal((await send(n,(await warehouse(n)).revision)).ok,true);
    }
    await db.exec(read("2026-12-08-withdrawal-return-workflow-v1.sql"));
    const stageMigration=read("2026-12-11-current-order-stage-v1.sql");
    await db.exec(stageMigration); await db.exec(stageMigration);
    const stage=async n=>(await call("erp_current_order_stages_v1",[[String(n)]]))[String(n)];
    for (const role of ["anon", "authenticated", "service_role"]) {
      const permission = await db.query("SELECT has_function_privilege($1,'public.erp_current_order_stages_v1(text[])','EXECUTE') allowed", [role]);
      assert.equal(permission.rows[0].allowed, role === "service_role");
    }
    assert.deepEqual(await call("erp_current_order_stages_v1",[Array(101).fill("194")]),{});
    assert.deepEqual(await stage(196),{state:"preparing",procurement:"waiting"});
    assert.deepEqual(await stage(198),{state:"preparing"});
    assert.equal((await stage(191)).state,"withdrawal_pickup");
    const view=(n,state)=>panel("buyer","procurement",state,String(n));
    const outstanding=await view(196,"not_started");
    const wire=outstanding.items.find(i=>i.code==="W-1").id;
    assert.equal((await change("purchaser",outstanding,"purchase",{[wire]:4.5})).ok,true);
    const warehouseBefore=await warehouse(196);
    const [real,unrelated]=warehouseBefore.items.map(i=>i.id);
    await assert.rejects(ready(warehouseBefore,{[real]:1},"viewer"),/Edit access required/);
    assert.equal((await ready(warehouseBefore,{[real]:2,[unrelated]:4})).ok,false);
    assert.deepEqual((await view(196,"purchased")).items.map(i=>i.qty),[4.5]);
    assert.equal(await view(196,"delivered"),undefined);
    const unbought=await ready(warehouseBefore,{[unrelated]:2});
    assert.equal(unbought.ok,true);assert.equal(unbought.procurementReceived,undefined);
    assert.deepEqual((await view(196,"purchased")).items.map(i=>i.qty),[4.5]); // same name, different item
    assert.equal((await ready(warehouseBefore,{[real]:2})).ok,false); // stale, no duplicate
    const warehouseNext=await warehouse(196);
    await db.exec(`CREATE FUNCTION public.test_receipt_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated receipt failure'; END $$;
      CREATE TRIGGER test_receipt_failure BEFORE UPDATE OF received ON erp_order_handoff_private.procurement_components
      FOR EACH ROW EXECUTE FUNCTION public.test_receipt_failure();`);
    await assert.rejects(ready(warehouseNext,{[real]:2.25}),/simulated receipt failure/);
    assert.equal((await warehouse(196)).revision,warehouseNext.revision); // prep rolled back with receipt
    assert.equal(await view(196,"delivered"),undefined);
    await db.exec(`DROP TRIGGER test_receipt_failure ON erp_order_handoff_private.procurement_components;
      DROP FUNCTION public.test_receipt_failure();`);
    const firstReady=await ready(warehouseNext,{[real]:2.25});
    assert.equal(firstReady.procurementReceived,true);
    assert.deepEqual((await view(196,"purchased")).items.map(i=>i.qty),[2.25]);
    assert.deepEqual((await view(196,"delivered")).items.map(i=>i.qty),[2.25]);
    assert.equal((await ready(warehouseNext,{[real]:2.25})).ok,false);
    assert.equal((await ready(await warehouse(196),{[real]:2.75})).procurementReceived,true);
    assert.equal(await view(196,"purchased"),undefined);
    assert.deepEqual(await stage(196),{state:"ready",procurement:"waiting"}); // unrelated shortage remains
    await db.exec(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,product_id,quantity_requested,quantity_progress,quantity_remaining,status,sv_approval)
     VALUES(205,'Request Products','owner','Owner','New relay','NR2',2,2,2,'In progress','Approved')`);
    assert.equal((await call("erp_order_handoff_decide_v1",["accounts","accounts","205",(await exact("accounts",205)).revision])).ok,true);
    assert.equal((await send(205,(await warehouse(205)).revision)).ok,true);
    const need205=await view(205,"not_started");
    assert.equal((await change("purchaser",need205,"purchase",{[need205.items[0].id]:2})).ok,true);
    assert.deepEqual(await stage(205),{state:"preparing",procurement:"incoming"});
    const stocked205=await warehouse(205);
    assert.equal((await ready(stocked205,{[stocked205.items[0].id]:2})).ok,true);
    assert.deepEqual(await stage(205),{state:"ready"});
    const delivered196=await view(196,"delivered");
    assert.deepEqual(delivered196.items.map(i=>i.qty),[4.5]); // .5 ordinary stock, not recorded as bought/received
    assert.deepEqual((await history("buyer",delivered196)).events.map(e=>e.action),
      ["procurement_referred","procurement_purchased","procurement_received","procurement_received"]);

    const legacy197=(await statuses("buyer","not_started","procurement","197")).orders[0];
    assert.equal((await move("purchaser",legacy197,"purchase")).ok,true);
    const w197=await warehouse(197);
    assert.equal((await ready(w197,{[w197.items[0].id]:1})).procurementReceived,true);
    assert.equal((await view(197,"purchased")).items[0].qty,3);
    assert.equal((await view(197,"delivered")).items[0].qty,1);
    assert.equal((await ready(await warehouse(197),{[w197.items[0].id]:3})).procurementReceived,true);
    assert.equal(await view(197,"purchased"),undefined);
    const done197=await view(197,"delivered");
    assert.equal(done197.items[0].qty,4);
    assert.deepEqual((await history("buyer",done197)).events.map(e=>e.action),
      ["procurement_referred","procurement_purchased","procurement_received","procurement_received"]);

    const w198=await warehouse(198);
    const plain=await ready(w198,{[w198.items[0].id]:2});
    assert.equal(plain.ok,true);assert.equal(plain.procurementReceived,undefined);
    const toSplit=await view(199,"not_started");
    assert.equal((await change("purchaser",toSplit,"purchase",{[toSplit.items[0].id]:3})).ok,true);
    const w199=await warehouse(199);
    const id199=w199.items[0].id;
    assert.equal((await ready(w199,{[id199]:2})).procurementReceived,true);
    const op=await receive(199,(await warehouse(199)).revision,{[id199]:1});
    assert.equal(op.success,true);
    await db.query("UPDATE orders SET status='Arrived' WHERE id=$1",[id199]);
    const opSplit=await receive(199,(await warehouse(199)).revision,{[id199]:1});
    assert.equal(opSplit.newRowIds.length,1);
    assert.equal((await ready(await warehouse(199),{[String(opSplit.newRowIds[0])]:1})).procurementReceived,true);
    assert.equal((await view(199,"delivered")).items[0].qty,3);
    assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.erp_order_handoff_prepare_with_procurement_v1(text,text,text,jsonb)','EXECUTE') allowed")).rows[0].allowed,false);


    // Save and revoke detailed switches via the same RPC as Users Center.
    await db.exec(readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql", import.meta.url), "utf8"));
    const permsSql=read("2026-12-11-procurement-detailed-permissions-v1.sql");
    await db.exec(permsSql);await db.exec(permsSql);
    const large = Array.from({length:251},(_,i)=>({key:`test.feature_${i}`,allowed:true,scope:"all"}));
    await db.query("SELECT * FROM public.erp_replace_member_feature_grants($1,$2,true)",["unassigned-fixture",JSON.stringify(large)]);
    assert.equal((await db.query("SELECT count(*)::int n FROM public.erp_member_feature_grants WHERE team_member_id='unassigned-fixture'")).rows[0].n,251);
    const profile = (member, specs, enabled=true) => db.query("SELECT * FROM public.erp_replace_member_feature_grants($1,$2,$3)",[
      member, JSON.stringify(Object.entries(specs).map(([key,allowed])=>({key:`orders.procurement.${key}`,allowed,scope:"all"}))), enabled,
    ]);
    const dbAccess = (who, fn) => db.query(`SELECT erp_order_handoff_private.${fn}($1) AS allowed`,[who]).then(r=>r.rows[0].allowed);
    assert.equal(await dbAccess("buyer","procurement_access"),true);
    assert.equal(await dbAccess("purchaser","procurement_can_buy"),true);
    assert.equal(await dbAccess("other","procurement_access"),false);
    await profile("purchaser",{view:true,view_details:true,mark_purchased:false});
    const open199=await view(199,"not_started");
    assert.ok(open199);
    await assert.rejects(change("purchaser",open199,"purchase",{[open199.items[0].id]:1}),/Procurement edit access/);
    await profile("purchaser",{view:true,view_details:false,mark_purchased:true,view_creator:true,history:true});
    assert.equal(await dbAccess("purchaser","procurement_can_buy"),false);
    await assert.rejects(history("purchaser",done197),/Procurement Orders access required/);
    await assert.rejects(pricing("purchaser",done197),/Procurement Orders access required/);
    await assert.rejects(creator("purchaser","procurement",null,done197.referralId,"delivered"),/creator access/);
    await profile("purchaser",{view:true,view_details:true,mark_purchased:true,history:true,view_creator:true});
    assert.equal(await dbAccess("purchaser","procurement_can_buy"),true);
    assert.ok((await history("purchaser",done197)).events.length);
    assert.equal(await creator("purchaser","procurement",null,done197.referralId,"delivered"),"owner");
    await profile("buyer",{view:true,view_details:true,mark_purchased:true});
    assert.equal(await dbAccess("buyer","procurement_can_buy"),false); // base View still cannot purchase
    await profile("other",{view:true,view_details:true,mark_purchased:true});
    assert.equal(await dbAccess("other","procurement_access"),false); // no Page Access row
    await profile("buyer",{view:false,view_details:true,mark_purchased:true});
    await assert.rejects(view(199,"not_started"),/Procurement Orders access required/);
    assert.equal(await dbAccess("buyer","procurement_access"),false);
    await profile("buyer",{view:false},false);
    assert.ok(await view(199,"not_started")); // disabled advanced profile retains legacy access
    assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.erp_procurement_history_v1(text,bigint)','EXECUTE') allowed")).rows[0].allowed,false);
    await db.exec("SET ROLE service_role");
    try { assert.ok((await history("purchaser",done197)).events.length); }
    finally { await db.exec("RESET ROLE"); }

    const manageSql=read("2026-12-11-procurement-management-v1.sql");
    await db.exec(manageSql); await db.exec(manageSql);
    const manage=(member,o,action,quantities=null)=>call("erp_procurement_manage_v1",
      [member,o.referralId,action,o.manageRevision,quantities]);
    const advanced={view:true,view_details:true,history:true,view_creator:true,mark_purchased:true,edit:true,delete:true,archive:true};
    await profile("purchaser",advanced);
    await db.exec(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,product_id,quantity_requested,quantity_progress,quantity_remaining,status,sv_approval)
     VALUES(206,'Request Products','owner','Owner','Manage fixture','MG',5,5,5,'In progress','Approved')`);
    assert.equal((await call("erp_order_handoff_decide_v1",["accounts","accounts","206",(await exact("accounts",206)).revision])).ok,true);
    assert.equal((await send(206,(await warehouse(206)).revision)).ok,true);
    const fresh=()=>panel("purchaser","procurement","not_started","206");
    const original=await db.query("SELECT * FROM orders WHERE order_number=206");
    let m=await fresh();
    const mKey=m.items[0].id;
    assert.equal(m.editLimits[mKey],5);
    await assert.rejects(manage("buyer",m,"edit",{[mKey]:2}),/Procurement permission/);
    await assert.rejects(manage("purchaser",m,"edit",{[mKey]:6}),/approved shortage/);
    assert.equal((await manage("purchaser",m,"edit",{[mKey]:2})).ok,true);
    assert.equal((await manage("purchaser",m,"delete")).ok,false); // stale revision
    m=await fresh();
    assert.deepEqual(m.items.map(i=>i.qty),[2]);
    assert.deepEqual((await db.query("SELECT * FROM orders WHERE order_number=206")).rows,original.rows);
    assert.equal((await manage("purchaser",m,"edit",{[mKey]:4})).ok,true);
    m=await fresh();
    assert.deepEqual(m.items.map(i=>i.qty),[4]);
    assert.equal((await history("purchaser",m)).events.at(-1).action,"procurement_edited");
    assert.equal((await manage("purchaser",m,"delete")).ok,true);
    assert.equal(await fresh(),undefined);
    assert.equal(await history("purchaser",m),null);
    assert.deepEqual(await status(206),{});
    assert.deepEqual((await db.query("SELECT * FROM orders WHERE order_number=206")).rows,original.rows);
    assert.equal((await db.query("SELECT action FROM erp_order_handoff_private.procurement_history WHERE referral_id=$1 ORDER BY id DESC LIMIT 1",[m.referralId])).rows[0].action,"procurement_deleted");
    assert.equal((await send(206,(await warehouse(206)).revision)).ok,true);
    const ref2=await fresh();
    assert.notEqual(ref2.referralId,m.referralId);
    assert.deepEqual(ref2.items.map(i=>i.qty),[5]);
    assert.equal((await change("purchaser",ref2,"purchase",{[mKey]:2})).ok,true);
    const leftover=await fresh();
    assert.equal(leftover.canDelete,false);
    assert.equal((await manage("purchaser",leftover,"delete")).ok,false);
    const beforeArchive=await view(197,"delivered");
    assert.equal(beforeArchive.canArchive,true);
    assert.equal((await manage("purchaser",beforeArchive,"archive")).ok,true);
    assert.equal(await view(197,"delivered"),undefined);
    const archived=await view(197,"archive");
    assert.equal(archived.archived,true);
    assert.equal(archived.state,"delivered");
    assert.equal((await history("purchaser",archived)).events.at(-1).action,"procurement_archived");
    assert.equal(await creator("purchaser","procurement",null,archived.referralId,"delivered"),"owner");
    assert.equal((await manage("purchaser",archived,"restore")).ok,true);
    assert.equal((await history("purchaser",await view(197,"delivered"))).events.at(-1).action,"procurement_restored");
    assert.equal(await view(197,"archive"),undefined);
    const allowedManage = (await db.query("SELECT has_function_privilege('authenticated','public.erp_procurement_manage_v1(text,bigint,text,text,jsonb)','EXECUTE') ok")).rows[0].ok;
    assert.equal(allowedManage,false);

  } finally { await db.close(); }
});
