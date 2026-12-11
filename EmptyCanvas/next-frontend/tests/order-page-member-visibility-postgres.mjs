import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const migration=fs.readFileSync(new URL("../sql/2026-12-11-order-page-member-visibility-v1.sql",import.meta.url),"utf8");
test("independent page selections and atomic supervision workflow",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE TABLE public.team_members(id bigint PRIMARY KEY,name text NOT NULL);
  INSERT INTO public.team_members VALUES(1,'Staff'),(2,'First'),(3,'Second'),(4,'Third');
  CREATE TABLE public.team_member_sv_schools(team_member_id bigint NOT NULL,visible_team_member_id bigint NOT NULL,
    visible_team_member_name text,PRIMARY KEY(team_member_id,visible_team_member_id));
  INSERT INTO public.team_member_sv_schools VALUES(1,4,'Third');
  CREATE TABLE public.orders(id bigint PRIMARY KEY,order_number bigint,team_member_id bigint);
  INSERT INTO public.orders VALUES(10,101,2),(11,101,2),(12,102,3),(13,103,3),(14,103,4),(15,104,NULL);
  CREATE SCHEMA erp_order_handoff_private;
  CREATE TABLE erp_order_handoff_private.procurement_referrals(id bigint primary key,order_number text);
  INSERT INTO erp_order_handoff_private.procurement_referrals VALUES(21,'101'),(22,'102'),(23,'103'),(24,'104');`);
  await db.exec(migration);await db.exec(migration);
  const call=async(name,args)=>(await db.query("SELECT public."+name+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") v",args)).rows[0].v;
  const save=(page,enabled,ids,expected=null)=>call("erp_order_page_members_save_v1",["1",page,enabled,ids,expected]);
  const visible=(page,owner="1")=>call("erp_order_page_visible_records_v1",[owner,page,["101","102","103","104"],["21","22","23","24"]]);
  const supervision=async()=> (await db.query("SELECT visible_team_member_id::text id FROM public.team_member_sv_schools ORDER BY id")).rows.map(row=>row.id);
  assert.deepEqual(await supervision(),["4"]);
  assert.deepEqual(await visible("orders.accounts"),{restricted:false});
  await save("orders.accounts",true,["2","3"]);
  await save("orders.warehouse",true,["3"]);
  await save("orders.procurement",true,["2"]);
  assert.deepEqual(await visible("orders.accounts"),{restricted:true,numbers:["101","102"],referrals:["21","22"]});
  assert.deepEqual(await visible("orders.warehouse"),{restricted:true,numbers:["102"],referrals:["22"]});
  assert.deepEqual(await visible("orders.procurement"),{restricted:true,numbers:["101"],referrals:["21"]});
  assert.deepEqual(await visible("orders.procurement","2"),{restricted:false});
  await assert.rejects(save("orders.procurement",true,["3"]),{code:"40001"});
  await save("orders.procurement",true,[],"1");
  assert.deepEqual(await visible("orders.procurement"),{restricted:true,numbers:[],referrals:[]});
  await save("orders.procurement",false,[],"2");
  assert.deepEqual(await visible("orders.procurement"),{restricted:false});
  await assert.rejects(save("orders.review",true,["9"]),{code:"23503"});
  assert.deepEqual(await supervision(),["4"]);
  await save("orders.review",true,["2","3"]);
  assert.deepEqual(await supervision(),["2","3"]);
  await save("orders.review",false,[],"1");
  assert.deepEqual(await supervision(),[]);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(visible("orders.procurement"),{code:"42501"});
  await assert.rejects(save("orders.review",true,["2"],"2"),{code:"42501"});
 } finally {await db.close();}
});
