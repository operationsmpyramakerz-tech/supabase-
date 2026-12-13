import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encodeSignaturePng, SIGNATURE_WIDTH, SIGNATURE_PIXELS } from "../lib/signature-image-policy.mjs";
const { PGlite } = await import(process.env.PGLITE_TEST_MODULE || "@electric-sql/pglite");
const sql = name => readFileSync(new URL("../sql/" + name + ".sql", import.meta.url), "utf8");

test("Accounts approval is signed atomically, retains the original signature and preserves old approvals", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true,school text);
      CREATE TABLE app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
      CREATE TABLE team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text);
      CREATE TABLE team_member_sv_schools(team_member_id text,visible_team_member_id text,visible_team_member_name text);
      CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,order_type text,team_member_id text,team_member_name text,
        product_name text,product_url text,unit_price numeric,quantity_requested numeric,quantity_progress numeric,quantity_edited_by_supervisor numeric,
        quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric,status text,sv_approval text,operations_approval text,rejected_reason text,
        issue_description text,order_receipt jsonb,person_received_by_operations text,reason text,receipt_number text);
      INSERT INTO team_members VALUES ('accounts','Fixture Accounts',true,NULL),('warehouse','Fixture Warehouse',true,NULL),
        ('viewer','Fixture Viewer',true,NULL),('owner','Fixture Owner',true,NULL),('other','Fixture Other',true,NULL);
      INSERT INTO orders(order_number,order_type,team_member_id,team_member_name,product_name,unit_price,quantity_requested,quantity_remaining,status,sv_approval)
        SELECT n,'Request Products','owner','Fixture Owner','Part',10,2,2,'In progress','Approved' FROM generate_series(190,192) n;`);
    for (const name of ["2026-11-30-signature-foundation-v1","2026-12-01-order-accounts-warehouse-handoff-v1",
      "2026-12-01-order-handoff-delivered-history-v2","2026-12-02-order-handoff-exact-read-v1",
      "2026-12-02-order-handoff-list-pagination-v2","2026-12-03-warehouse-partial-preparation-v1"]) await db.exec(sql(name));
    await db.exec(`
      -- Empty Procurement table models only the unused referral side of the existing visibility RPC.
      CREATE TABLE erp_order_handoff_private.procurement_referrals(id bigint,order_number text);
      INSERT INTO team_member_page_access SELECT 'accounts',id,true,'edit' FROM app_pages WHERE page_key='accounts-orders';
      INSERT INTO team_member_page_access SELECT 'viewer',id,true,'view' FROM app_pages WHERE page_key='accounts-orders';
      INSERT INTO team_member_page_access SELECT 'warehouse',id,true,'edit' FROM app_pages WHERE page_key='warehouse-orders';`);
    const call = async (fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") result",args)).rows[0].result;
    const exact = (scope,n) => call("erp_order_handoff_exact_v1",[scope,scope,String(n)]).then(x=>x.orders[0]);
    const legacy = await exact("accounts",190);
    assert.equal((await call("erp_order_handoff_decide_v1",["accounts","accounts","190",legacy.revision])).ok,true);
    const original=(await db.query("SELECT * FROM orders ORDER BY id")).rows;
    await db.exec(sql("2026-12-11-order-page-member-visibility-v1"));
    const migration=sql("2026-12-13-accounts-order-signature-v1");
    await db.exec(migration); await db.exec(migration);
    assert.deepEqual((await db.query("SELECT * FROM orders ORDER BY id")).rows,original);
    const read=(actor,scope,n)=>call("erp_accounts_order_signature_read_v1",[actor,scope,String(n)]);
    assert.equal(await read("warehouse","warehouse",190),null);
    assert.equal((await exact("warehouse",190)).state,"preparing");

    const form=await exact("accounts",191);
    const sign=(version, confirmed=true, actor="accounts", revision=form.revision, n="191")=>
      call("erp_accounts_order_sign_v1",[actor,n,revision,version,confirmed]);
    assert.equal((await call("erp_order_handoff_decide_v1",["accounts","accounts","191",form.revision])).ok,false);
    await assert.rejects(sign(null),/saved signature/);
    await assert.rejects(sign("1",false),/saved signature/);
    await assert.rejects(sign("1",true,"viewer"),/edit access/i);
    assert.match((await sign("1")).error,/Register your signature/);
    assert.equal(await exact("warehouse",191),undefined);

    const makeInk=shift=>{
      const pixels=Buffer.alloc(SIGNATURE_PIXELS);
      for(let x=35;x<440;x++) for(let t=0;t<4;t++) pixels[(65+shift+Math.floor(Math.sin(x/15)*18)+t)*SIGNATURE_WIDTH+x]=255;
      return encodeSignaturePng(pixels.toString("base64"));
    };
    const ink=makeInk(0), next=makeInk(20), otherInk=makeInk(35);
    const save=(id,old,signature)=>call("erp_signature_save_v1",[id,old,signature.png,signature.digest,"draw"]);
    const own=await save("accounts",null,ink), other=await save("other",null,otherInk);
    assert.match((await sign(other.version)).error,/signature changed/i);
    assert.match((await sign(own.version,true,"accounts","b".repeat(32))).error,/Order changed/);
    await call("erp_order_page_members_save_v1",["accounts","orders.accounts",true,["other"],null]);
    await assert.rejects(sign(own.version),/access required/i);
    await call("erp_order_page_members_save_v1",["accounts","orders.accounts",true,["owner"],1]);
    assert.deepEqual(await sign(own.version),{ok:true});
    assert.match((await sign(own.version)).error,/no longer waiting/);
    const picked=await exact("warehouse",191);
    assert.equal(picked.state,"preparing");
    const approved=await read("accounts","accounts",191);
    assert.equal(approved.name,"Fixture Accounts");
    assert.equal(approved.version,own.version);
    assert.equal(approved.png,ink.png);
    assert.equal(approved.digest,ink.digest);
    assert.equal(Date.parse(approved.decidedAt),Date.parse(picked.accountsAt));
    assert.deepEqual(await read("warehouse","warehouse",191),approved);
    await assert.rejects(read("warehouse","accounts",191),/Page access required/);
    await call("erp_order_page_members_save_v1",["warehouse","orders.warehouse",true,["other"],null]);
    await assert.rejects(read("warehouse","warehouse",191),/visibility access/i);
    await call("erp_order_page_members_save_v1",["warehouse","orders.warehouse",true,["owner"],1]);

    const changed=await save("accounts",own.version,next);
    assert.deepEqual(await read("warehouse","warehouse",191),approved);
    assert.equal((await call("erp_order_handoff_prepare_v1",["warehouse","191",picked.revision,{"2":1}])).ok,true);
    assert.deepEqual(await read("warehouse","warehouse",191),approved);
    assert.equal((await db.query("SELECT count(*)::int FROM erp_order_handoff_private.events WHERE order_number='191' AND event_type='accounts_approved'")).rows[0].count,1);

    const pending=await exact("accounts",192);
    assert.match((await sign(own.version,true,"accounts",pending.revision,"192")).error,/signature changed/i);
    assert.deepEqual(await sign(changed.version,true,"accounts",pending.revision,"192"),{ok:true});
    await db.exec("UPDATE orders SET unit_price=15 WHERE order_number=192");
    assert.equal(await read("warehouse","warehouse",192),null);
    const revised=await exact("accounts",192);
    assert.notEqual(revised.revision,pending.revision);
    assert.deepEqual(await sign(changed.version,true,"accounts",revised.revision,"192"),{ok:true});
    assert.equal((await read("warehouse","warehouse",192)).version,changed.version);
    assert.equal((await db.query("SELECT count(*)::int FROM erp_order_handoff_private.events WHERE order_number='192' AND accounts_signature_version_id IS NOT NULL")).rows[0].count,2);

    await db.exec("SET ROLE authenticated");
    await assert.rejects(read("accounts","accounts",191),/permission denied/);
    await assert.rejects(sign(own.version),/permission denied/);
    await db.exec("RESET ROLE");
  } finally { await db.close(); }
});
