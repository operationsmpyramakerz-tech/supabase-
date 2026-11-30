import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=readFileSync(new URL("../sql/2026-11-30-approval-page-access-v1.sql",import.meta.url),"utf8");

test("Page Access registration is default-off, independent, private, revocable and repeatable without changing other grants",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
  CREATE TABLE public.team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
  CREATE TABLE public.app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
   page_key text UNIQUE NOT NULL,page_name text NOT NULL,route_path text NOT NULL,module_name text,
   sort_order int,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
  CREATE TABLE public.team_member_page_access(team_member_id text,page_id bigint,access_level text,is_enabled boolean,
   PRIMARY KEY(team_member_id,page_id));
  INSERT INTO team_members VALUES('abdullah','Abdullah',true),('other','Other',true),('admin','Admin',true),('inactive','Inactive',false);
  INSERT INTO app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
   VALUES('home','Home','/next/home','General',1,true,true,true),('account','User Profile','/next/account','Account',2,true,true,false);
  INSERT INTO team_member_page_access SELECT 'other',id,'edit',true FROM app_pages;
  INSERT INTO team_member_page_access SELECT 'admin',id,'admin',true FROM app_pages;`);
  const old=(await db.query("SELECT * FROM team_member_page_access ORDER BY team_member_id,page_id")).rows;
  const check=async(member,page)=>(await db.query("SELECT public.erp_approval_page_access_v1($1,$2) AS allowed",[member,page])).rows[0].allowed;
  const enable=async(member,page,level="edit")=>db.query("INSERT INTO team_member_page_access SELECT $1,id,$3,true FROM app_pages WHERE page_key=$2 ON CONFLICT(team_member_id,page_id) DO UPDATE SET is_enabled=true,access_level=excluded.access_level",[member,page,level]);
  const center="approvals-center",settings="approval-settings";
  await db.exec(sql);await db.exec(sql);
  assert.deepEqual((await db.query("SELECT * FROM team_member_page_access ORDER BY team_member_id,page_id")).rows,old);
  const pages=(await db.query("SELECT page_key,page_name,route_path,is_active,is_assignable,visible_in_sidebar FROM app_pages WHERE module_name='Approvals' ORDER BY sort_order")).rows;
  assert.equal(pages.length,2);
  assert.deepEqual(pages.map(p=>p.page_name),["Approvals Center","Signature & Approval Settings"]);
  assert.ok(pages.every(p=>p.is_active&&p.is_assignable&&!p.visible_in_sidebar));
  for(const member of ["abdullah","other","admin","inactive","missing"]) for(const page of [center,settings]) assert.equal(await check(member,page),false);
  await enable("abdullah",center);
  assert.equal(await check("abdullah",center),true);assert.equal(await check("abdullah",settings),false);
  await enable("abdullah",settings);
  await db.exec(sql);
  assert.equal(await check("abdullah",center),true);assert.equal(await check("abdullah",settings),true);
  for(const member of ["other","admin"])for(const page of [center,settings])assert.equal(await check(member,page),false);
  await enable("inactive",center);assert.equal(await check("inactive",center),false);
  await db.exec("UPDATE team_member_page_access SET is_enabled=false WHERE team_member_id='abdullah' AND page_id=(SELECT id FROM app_pages WHERE page_key='approvals-center')");
  assert.equal(await check("abdullah",center),false);assert.equal(await check("abdullah",settings),true);
  assert.equal(await check("abdullah","home"),false);assert.equal(await check("abdullah","anything"),false);
  await db.exec("SET ROLE anon");await assert.rejects(check("abdullah",settings),/permission denied/);
  await db.exec("RESET ROLE; SET ROLE authenticated");await assert.rejects(check("abdullah",settings),/permission denied/);
  await db.exec("RESET ROLE; SET ROLE service_role");assert.equal(await check("abdullah",settings),true);
  await db.exec("RESET ROLE");assert.deepEqual((await db.query("SELECT * FROM team_member_page_access WHERE team_member_id IN ('other','admin') ORDER BY team_member_id,page_id")).rows,old);
 }finally{await db.close();}
});
