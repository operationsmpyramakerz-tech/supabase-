import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encodeSignaturePng, SIGNATURE_WIDTH, SIGNATURE_PIXELS } from "../lib/signature-image-policy.mjs";
const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const sql = name => readFileSync(new URL("../sql/" + name, import.meta.url), "utf8");

test("same-order amendment requires both signatures, preserves receipt and adds only an unprepared balance", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
      CREATE TABLE team_member_sv_schools(team_member_id text,visible_team_member_id text,visible_team_member_name text);
      CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,
        order_type text,team_member_id text,team_member_name text,product_id text,product_name text,
        unit_price numeric,quantity_requested numeric,quantity_edited_by_supervisor numeric,
        quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric DEFAULT 0,
        status text DEFAULT 'Under Supervision',sv_approval text,rejected_reason text,
        issue_description text,reason text,order_receipt jsonb,person_received_by_operations text,
        product_url text, product_tag text, priority_level text, requested_delivery_date text, notion_created_time timestamptz,
        quantity_progress numeric, receipt_number text);
      CREATE TABLE stocktaking(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, source_order_id bigint);
      CREATE TABLE erp_member_scope_team_links(manager_member_id text,visible_member_id text);
      CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,
        page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
      CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
      INSERT INTO team_members(id,name,is_active) VALUES ('original','Original',true),('target','Target',true),('blocked','No Reviewer',true),
        ('accounts','Accounts',true),('warehouse','Warehouse',true),('inactive','Inactive',false),('first','First',true),('second','Second',true),('admin','Admin',true);
      INSERT INTO team_member_sv_schools(team_member_id,visible_team_member_id) VALUES
        ('first','original'),('first','target'),('second','original'),('second','target');
      INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,quantity_requested)
        VALUES(100,'Request Products','original','Original','Legacy',4);
    `);
    await db.exec(readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql", import.meta.url),"utf8"));
    for (const f of ["signature-foundation","approval-engine","signature-approval-settings"]) await db.exec(sql("2026-11-30-" + f + "-v1.sql"));
    const call = async (name,args) => (await db.query("SELECT public."+name+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") result",args)).rows[0].result;
    const grant = (id,keys) => call("erp_replace_member_feature_grants",[id,JSON.stringify(keys.map(key=>({key,allowed:true,scope:"all"}))),true]);
    const reviewKeys = ["orders.review.view","orders.review.view_details","orders.review.approve","orders.review.bulk_approve"];
    await grant("first",reviewKeys); await grant("second",reviewKeys);
    await grant("original",["orders.my.view","orders.my.view_details"]);
    await grant("target",["orders.my.view","orders.my.view_details"]);
    await grant("admin",["account.view","account.signature_settings_manage","orders.operations.view","orders.operations.edit"]);
    const action = "orders.review.request_products";
    const policy = await call("erp_approval_settings_save_v1",["admin","Admin",action,null,true,"sequential",
      JSON.stringify([{memberId:"first",label:"First"},{memberId:"second",label:"Second"}])]);
    assert.equal(policy.ok,true,JSON.stringify(policy));
    for (const f of ["2026-11-30-orders-review-sign-approve-v1.sql","ERP_Phase2Q3F_Atomic_Order_Actions.sql",
      "2026-12-01-order-accounts-warehouse-handoff-v1.sql","2026-12-01-order-handoff-delivered-history-v2.sql",
      "2026-12-02-order-history-timeline-v1.sql","2026-12-02-order-history-actors-archive-v4.sql",
      "2026-12-02-authorized-signed-order-delete-v1.sql"]) await db.exec(sql(f));
    for (const f of ["2026-12-02-order-handoff-list-pagination-v2.sql","2026-12-03-order-handoff-legacy-owner-v1.sql",
      "2026-12-03-warehouse-partial-preparation-v1.sql","2026-12-11-order-page-member-visibility-v1.sql","2026-12-13-accounts-order-signature-v1.sql"])
      await db.exec(sql(f));
    const migration=sql("2026-12-17-operations-order-amendments-v1.sql");
    await db.exec(migration);await db.exec(migration);
    await db.exec(`INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
      INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';`);
    const png = Buffer.alloc(SIGNATURE_PIXELS);
    for (let x=40;x<400;x++) {const y=75+Math.floor(Math.sin(x/15)*20); for(let i=0;i<4;i++) png[(y+i)*SIGNATURE_WIDTH+x]=255;}
    const image = encodeSignaturePng(png.toString("base64"));
    for (const actor of ["first","second"]) await call("erp_signature_save_v1",[actor,null,image.png,image.digest,"draw"]);
    const seed = n => db.query(`INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,quantity_requested)
      VALUES($1,'Request Products','original','Original','Cable',2),($1,'Request Products','original','Original','Motor',3)`,[n]);
    const rows = async n => (await db.query("SELECT id::text,team_member_id,team_member_name,quantity_requested::int,status FROM orders WHERE order_number=$1 ORDER BY id",[n])).rows;
    const transfer = (n,ids,target="target",actor="admin",owner="original",name="Original") =>
      call("erp_operations_transfer_creator_v1",[String(n),ids,owner,name,target,actor]);
    const view = (n,actor,p=null) => call("erp_orders_review_sign_v1",[String(n),action,actor,actor,p?"decide":"read",
      p?.request.id??null,p?.request.documentRevision??null,p?.signatureVersion??null,p?"approve":null,null,!!p,true,true]);

    await call("erp_signature_save_v1",["accounts",null,image.png,image.digest,"draw"]);
    await seed(215);
    const original=await rows(215), ids=original.map(x=>x.id);
    const firstReview=await view(215,"first");
    await view(215,"first",firstReview);
    await view(215,"second",await view(215,"second"));
    const getSignature=async name=>(await call("erp_signature_current_v1",[name,false])).version;
    const s0=(await call("erp_order_handoff_exact_v1",["accounts","accounts","215"])).orders[0];
    assert.equal((await call("erp_accounts_order_sign_v1",["accounts","215",s0.revision,await getSignature("accounts"),true])).ok,true);
    const wh=()=>call("erp_order_handoff_exact_v1",["warehouse","warehouse","215"]).then(x=>x.orders[0]);
    const prep=await wh();
    assert.equal((await call("erp_order_handoff_prepare_v1",["warehouse","215",prep.revision,{[ids[0]]:1}])).ok,true);
    const beforeReceipt=await wh();
    await call("erp_order_handoff_receive_v2",["215",{[ids[0]]:1},"Operator","R-OLD",null,beforeReceipt.revision]);
    const receipt=async()=>(await db.query("SELECT id,quantity_received_by_operations,status,receipt_number,order_receipt FROM orders WHERE order_number=215 ORDER BY id LIMIT 2")).rows;
    const savedReceipt=await receipt();
    const stage=(lines,actor="admin")=>call("erp_stage_order_amendment_v1",["215",ids,actor,lines]);
    const delta=[{id:ids[0],qty:4,expected:2},{id:ids[1],qty:0,expected:3},{productId:"71",name:"Sensor",unitPrice:20,qty:2}];
    await assert.rejects(stage(delta,"first"),/Edit Operations Orders/);
    await assert.rejects(stage([{id:ids[0],qty:0,expected:2}]),/already prepared or received/);
    await assert.rejects(stage([{id:ids[0],qty:4,expected:1}]),/quantity changed/);
    const reviewSnapshot=(await db.query("SELECT document_snapshot FROM erp_approvals_private.requests WHERE subject_key='order:215'")).rows[0].document_snapshot;
    const accountsSnapshot=(await db.query("SELECT document FROM erp_order_handoff_private.events WHERE order_number='215' AND event_type='accounts_approved'")).rows[0].document;
    await db.exec(`INSERT INTO stocktaking(source_order_id) VALUES(${ids[0]})`);
    const staged=await stage(delta);assert.equal(staged.orderNumber,"215");assert.deepEqual(await receipt(),savedReceipt);
    await assert.rejects(stage(delta),/already waiting/);
    const queue=(actor,mode)=>call("erp_list_order_amendments_v1",[actor,mode]);
    assert.equal((await queue("target","review")).length,0);
    const pending=(await queue("first","review"))[0];assert.equal(pending.document.lines.length,3);
    assert.equal((await queue("accounts","accounts")).length,0);
    const vote=async(actor,mode,signature=null,decision="approve")=>call("erp_decide_order_amendment_v1",
      [actor,mode,pending.id,pending.revision,decision==="approve"?signature??await getSignature(actor):null,decision,true]);
    await assert.rejects(vote("second","review"),/current approver/);
    assert.equal((await vote("first","review")).status,"pending");
    assert.equal((await vote("second","review")).status,"approved");
    assert.equal((await queue("accounts","accounts")).length,1);
    assert.deepEqual(await receipt(),savedReceipt);
    await assert.rejects(vote("accounts","accounts","99"),/signature is missing or changed/);
    assert.equal((await vote("accounts","accounts")).status,"applied");
    assert.deepEqual(await receipt(),savedReceipt);
    assert.deepEqual((await db.query("SELECT document_snapshot FROM erp_approvals_private.requests WHERE subject_key='order:215'")).rows[0].document_snapshot,reviewSnapshot);
    assert.deepEqual((await db.query("SELECT document FROM erp_order_handoff_private.events WHERE order_number='215' AND event_type='accounts_approved' ORDER BY id")).rows[0].document,accountsSnapshot);
    assert.equal((await db.query("SELECT count(*)::int n FROM stocktaking")).rows[0].n,1);
    let now=await wh();
    assert.deepEqual(now.items.map(x=>[x.name,x.requestedQty,x.collectedQty,x.toPrepareQty]).sort(),[
      ["Cable",4,1,3],["Motor",0,0,0],["Sensor",2,0,2]]);
    const sensor=now.items.find(x=>x.name==="Sensor");
    assert.equal((await rows(215)).find(x=>x.id===ids[1]).quantity_requested,0);
    // The cancelled row is retained for the original signed document and cannot
    // be prepared or received after approval.
    const cancelPrep=await call("erp_order_handoff_prepare_v1",["warehouse","215",now.revision,{[ids[1]]:1}]);
    assert.equal(cancelPrep?.ok,false,JSON.stringify(cancelPrep));
    await assert.rejects(db.exec(`UPDATE orders SET status='Shipped',quantity_received_by_operations=1 WHERE id=${sensor.id}`),/Warehouse-ready/);
    assert.equal((await call("erp_order_handoff_prepare_v1",["warehouse","215",now.revision,{[sensor.id]:2}])).ok,true);
    now=await wh();
    const activeIds=(await rows(215)).map(x=>x.id);
    await assert.rejects(call("erp_stage_order_amendment_v1",["215",activeIds,"admin",[{id:sensor.id,qty:0,expected:2}]]),/already prepared or received/);
    assert.equal((await call("erp_order_handoff_receive_v2",["215",{[sensor.id]:2},"Operator","R-NEW",null,now.revision])).success,true);
    assert.deepEqual(await receipt(),savedReceipt);
    await assert.rejects(db.exec(`UPDATE orders SET quantity_requested=99 WHERE id=${ids[0]}`),/Material edits require a new order/);
    const signatures=(await db.query("SELECT count(*)::int AS n FROM erp_approvals_private.decisions WHERE decision='approve'")).rows[0].n;
    assert.equal(signatures,4);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(stage(delta),/permission denied/);
    await db.exec("RESET ROLE");
  } finally { await db.close(); }
});
