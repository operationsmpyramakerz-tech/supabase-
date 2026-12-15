import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encodeSignaturePng, SIGNATURE_WIDTH, SIGNATURE_PIXELS } from "../lib/signature-image-policy.mjs";
const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const sql = name => readFileSync(new URL("../sql/" + name, import.meta.url), "utf8");

test("creator transfer moves unsigned Request Products, restarts review, and preserves signed orders", async () => {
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
        issue_description text,reason text,order_receipt jsonb,person_received_by_operations text);
      CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,
        page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
      CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
      INSERT INTO team_members(id,name,is_active) VALUES ('original','Original',true),('target','Target',true),('blocked','No Reviewer',true),
        ('inactive','Inactive',false),('first','First',true),('second','Second',true),('admin','Admin',true);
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
    const migration = sql("2026-12-15-order-creator-transfer-v1.sql");
    await db.exec(migration); await db.exec(migration);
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
    for (const n of [210,211,212,213]) await seed(n);
    const before = await rows(210); const ids = before.map(r=>r.id);
    const originalReview = await view(210,"first");
    await assert.rejects(db.exec("UPDATE orders SET team_member_id='target' WHERE order_number=210"),/cannot change its source identity/);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(transfer(210,ids),/permission denied/);
    await db.exec("RESET ROLE; SET ROLE service_role");
    await assert.rejects(transfer(210,ids,"target","original"),/Edit Operations Orders access/);
    await assert.rejects(transfer(210,ids.slice(0,1)),/order or its owner changed/);
    await assert.rejects(transfer(210,ids,"blocked"),/assigned approvers cannot review/);
    await assert.rejects(transfer(210,ids,"inactive"),/no longer active/);
    await db.exec("RESET ROLE");
    assert.deepEqual(await rows(210),before);

    await db.exec("SET ROLE service_role");
    assert.deepEqual(await transfer(210,ids),{ok:true,changed:true,creator:{id:"target",name:"Target"}});
    await db.exec("RESET ROLE");
    assert.deepEqual(await rows(210),before.map(r=>({...r,team_member_id:"target",team_member_name:"Target"})));
    const approval = await view(210,"first");
    assert.equal(approval.request.cycle,originalReview.request.cycle+1);
    assert.equal(approval.request.status,"pending");
    assert.equal(approval.request.approvedCount,0);
    assert.notEqual(approval.request.documentRevision,originalReview.request.documentRevision);
    assert.notEqual((await view(210,"first",originalReview)).ok,true);
    assert.equal((await view(210,"target")).ok,true);
    assert.notEqual((await view(210,"original")).ok,true);
    await assert.rejects(transfer(210,ids),/order or its owner changed/);

    const partial = await view(211,"first");
    assert.equal((await view(211,"first",partial)).status,"pending");
    await assert.rejects(transfer(211,(await rows(211)).map(r=>r.id)),/cannot change owner/);
    assert.equal((await view(211,"second")).request.approvedCount,1);
    const full = await view(212,"first");
    await view(212,"first",full);
    assert.equal((await view(212,"second",await view(212,"second"))).status,"approved");
    await assert.rejects(transfer(212,(await rows(212)).map(r=>r.id)),/cannot change owner/);

    await db.exec("ALTER TABLE orders ADD CONSTRAINT test_owner_atomic CHECK(order_number<>213 OR team_member_id='original')");
    await assert.rejects(transfer(213,(await rows(213)).map(r=>r.id)),/test_owner_atomic/);
    assert.equal((await view(213,"first")).request.cycle,1);
    assert.ok((await rows(213)).every(r=>r.team_member_id==="original"));
    assert.equal((await transfer(100,(await rows(100)).map(r=>r.id))).ok,true);
    assert.equal((await view(100,"first")).legacy,true);
  } finally { await db.close(); }
});
