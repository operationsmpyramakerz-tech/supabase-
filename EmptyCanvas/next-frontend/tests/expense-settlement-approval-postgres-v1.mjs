import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/2026-11-30-"+name+"-v1.sql",import.meta.url),"utf8");
const permissions=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");

test("Expense settlement pilot: default off, exact owner, receipt revisions, financial isolation",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE public.team_members(id text PRIMARY KEY,name text,employee_code text,is_active boolean DEFAULT true);
   CREATE TABLE public.team_member_sv_schools(team_member_id text,visible_team_member_id text);
   CREATE TABLE public.orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,
    order_type text,team_member_id text,team_member_name text,product_id text,product_name text,
    unit_price numeric,quantity_requested numeric,quantity_edited_by_supervisor numeric,
    quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric DEFAULT 0,
    status text DEFAULT 'Under Supervision',sv_approval text,rejected_reason text,
    issue_description text,reason text,order_receipt jsonb,person_received_by_operations text, notion_created_time timestamptz,
    serial_number text,actual_issue_description text,repair_action text,resolution_method text,spare_parts_replaced jsonb);
   CREATE TABLE public.app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,
    route_path text,module_name text,sort_order int,is_active boolean,is_assignable boolean,visible_in_sidebar boolean);
   CREATE TABLE public.team_member_page_access(team_member_id text,page_id bigint,access_level text,is_enabled boolean,PRIMARY KEY(team_member_id,page_id));
   INSERT INTO team_members(id,name) VALUES('owner','Owner'),('first','First'),('second','Second'),('other','Other'),('admin','Admin');
   INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
     VALUES('projects-preparing','Projects Preparing','/next/projects-preparing','Operations',46,true,true,true),('expenses','Expenses','/next/expenses','Finance',47,true,true,true),('expenses-users','Expenses Users','/next/expenses/users','Finance',48,true,true,true);
   CREATE TABLE public.erp_preparing_projects(id uuid PRIMARY KEY,name text NOT NULL,deleted_at timestamptz);
   CREATE TABLE public.erp_preparing_project_stage_closures(project_id uuid REFERENCES public.erp_preparing_projects(id),stage_key text,closed_by_id text,closed_by_name text,closed_at timestamptz,documents jsonb,PRIMARY KEY(project_id,stage_key));
   INSERT INTO erp_preparing_projects VALUES('11111111-1111-4111-8111-111111111111','Sample Project',null),('22222222-2222-4222-8222-222222222222','Other Project',null);
   INSERT INTO erp_preparing_project_stage_closures VALUES
    ('11111111-1111-4111-8111-111111111111','testing','owner','Owner','2026-11-20T10:00Z','[{"name":"Testing form.pdf","path":"11111111-1111-4111-8111-111111111111/testing/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.pdf","mime":"application/pdf","size":1500}]'),
    ('11111111-1111-4111-8111-111111111111','warehouse','owner','Owner','2026-11-20T11:00Z','[{"name":"Warehouse form.pdf","path":"11111111-1111-4111-8111-111111111111/warehouse/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.pdf","mime":"application/pdf","size":1500}]');
   UPDATE team_members SET employee_code='EMP-01' WHERE id='owner';
   UPDATE team_members SET employee_code='DUP' WHERE id IN ('first','second');
   CREATE TABLE public.expenses(id text PRIMARY KEY,user_id text,team_member_name text,notion_created_time timestamptz,expense_date date,reason text,funds_type text,from_location text,to_location text,cash_in numeric,cash_out numeric,orders_raw text,orders_names text,screenshot text);
   INSERT INTO expenses VALUES
    ('receipt-1','EMP-01','Owner','2026-11-22T10:00Z','2026-11-22','Settled my account','Cash Payment','Treasurer','Owner',0,120.123,'AB-123','AB-123',null),
    ('ordinary','EMP-01','Owner','2026-11-22T11:00Z','2026-11-22','Travel','Cash Payment','Treasurer','Owner',0,20,null,null,null),
    ('ambiguous','DUP','Owner','2026-11-22T10:00Z','2026-11-22','Settled my account','Cash Payment','Treasurer','Owner',0,1,'R','R',null),
    ('unknown','missing','Owner','2026-11-22T10:00Z','2026-11-22','Settled my account','Cash Payment','Treasurer','Owner',0,1,'R','R',null);
   `);
  await db.exec(permissions);
  for(const file of ["signature-foundation","approval-engine","signature-approval-settings","orders-review-sign-approve","orders-review-pdf-signatures","approval-page-access","maintenance-report-approval","preparing-stage-approval"])await db.exec(sql(file));
  const snapshot=async()=>(await db.query("SELECT * FROM expenses ORDER BY id")).rows;
  const old=await snapshot();
  const calls=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const grant=async(id,keys,scope="all")=>db.query("SELECT * FROM public.erp_replace_member_feature_grants($1,$2,true)",[id,JSON.stringify(keys.map(key=>({key,allowed:true,scope})))]);
  const own=["expenses.view","expenses.settle","expenses.export","expenses.screenshot"],review=["expenses.users.view","expenses.users.export"];
  const migration=sql("expense-settlement-approval");
  await db.exec(migration);await db.exec(migration);
  assert.deepEqual(await snapshot(),old);
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_approvals_private.requests")).rows[0].n,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM team_member_page_access")).rows[0].n,0);
  const access=(member,role="own")=>calls("erp_expense_settlement_approval_access_v1",[member,role]);
  const enable=(member,key="expense-settlement-approvals",level="edit")=>db.query("INSERT INTO team_member_page_access SELECT $1,id,$3,true FROM app_pages WHERE page_key=$2 ON CONFLICT(team_member_id,page_id) DO UPDATE SET access_level=excluded.access_level,is_enabled=true",[member,key,level]);
  for(const member of ["owner","first","second","other","admin"]){await grant(member,[...own,...review]);await enable(member,"expenses");await enable(member,"expenses-users");assert.equal(await access(member),false);}
  await grant("admin",[...own,...review,"account.view","account.signature_settings_manage"]);
  await enable("owner");await enable("first");await enable("second","expense-settlement-approvals","view");await enable("other");
  assert.equal(await access("owner"),true);assert.equal(await access("admin"),false);
  const adapter=(actor,op="read",req=null,rev=null,sig=null,decision=null,reason=null,confirmed=false,expense="receipt-1")=>calls("erp_expense_settlement_approval_v1",[expense,actor,actor,op,req,rev,sig,decision,reason,confirmed]);
  const read=(actor="owner",expense="receipt-1")=>adapter(actor,"read",null,null,null,null,null,false,expense);
  const submit=(state,actor="owner")=>adapter(actor,"submit",state.request?.id??null,state.currentRevision,null,null,null,true);
  const decide=(state,actor,decision="approve",reason=null,confirmed=true)=>adapter(actor,"decide",state.request.id,state.currentRevision,decision==="approve"?state.signatureVersion:null,decision,reason,confirmed);
  let state=await read();assert.equal(state.ok,true,JSON.stringify(state));assert.equal(state.document.cashOut,"120.123");assert.equal(state.document.receipt,"AB-123");
  for(const id of ["ordinary","ambiguous","unknown"])assert.equal((await read("owner",id)).ok,false);
  assert.equal((await read("first")).ok,false);
  const list=await calls("erp_expense_settlement_approval_list_v1",["owner"]);assert.deepEqual(list.items.map(i=>i.expenseId),["receipt-1"]);assert.deepEqual((await calls("erp_expense_settlement_approval_list_v1",["first"])).items,[]);
  assert.equal(state.canSubmit,false);assert.equal((await submit(state)).ok,false);
  const config=await calls("erp_approval_settings_save_v1",["admin","Admin","expenses.settlement",null,true,"sequential",JSON.stringify([{memberId:"first",label:"First"},{memberId:"second",label:"Second"}])]);
  assert.equal(config.ok,true,JSON.stringify(config));
  state=await read();assert.equal(state.canSubmit,true);assert.equal((await submit(state)).code,"approver_access_required");
  await enable("second");await grant("second",[...own,...review],"own");
  assert.equal((await submit(state)).code,"approver_access_required");await grant("second",review);
  assert.equal((await submit(state)).ok,true);assert.equal((await read("other")).ok,false);
  const pixel=Buffer.alloc(SIGNATURE_PIXELS);
  for(let x=40;x<400;x++){const y=75+Math.floor(Math.sin(x/15)*20);for(let i=0;i<4;i++)pixel[(y+i)*SIGNATURE_WIDTH+x]=255;}
  const image=encodeSignaturePng(pixel.toString("base64"));
  for(const member of ["first","second"])assert.equal((await calls("erp_signature_save_v1",[member,null,image.png,image.digest,"draw"])).ok??true,true);
  let first=await read("first"),second=await read("second");assert.equal(first.canAct,true);assert.equal(second.canAct,false);
  assert.equal((await decide(second,"second")).ok,false);
  assert.equal((await decide(first,"first","approve",null,false)).code,"confirmation_required");
  assert.equal((await decide(first,"first")).ok,true);
  second=await read("second");assert.equal(second.canAct,true);assert.equal((await decide(second,"second")).ok,true);
  const approved=await read();assert.equal(approved.request.verifiedCurrentApproval,true);
  const cert=await adapter("owner","certificate",null,approved.currentRevision);assert.equal(cert.ok,true,JSON.stringify(cert));assert.equal(cert.certificate.signatures.length,2);
  assert.equal((await adapter("other","certificate",null,approved.currentRevision)).ok,false);
  assert.deepEqual(await snapshot(),old);
  await db.exec("UPDATE expenses SET cash_out=99 WHERE id='ordinary'");
  assert.equal((await read()).request.verifiedCurrentApproval,true);
  await db.exec("UPDATE expenses SET cash_out=130.123 WHERE id='receipt-1'");
  state=await read();assert.equal(state.request.effectiveStatus,"reapproval_required");assert.equal(state.canSubmit,true);
  assert.equal((await adapter("first","center",approved.request.id)).stale,true);
  assert.equal((await adapter("owner","certificate",null,approved.currentRevision)).ok,false);
  assert.equal((await submit(approved)).ok,false);assert.equal((await submit(state)).ok,true);
  first=await read("first");assert.equal(first.request.cycle,2);assert.equal(first.request.approvedCount,0);
  assert.equal((await decide(first,"first","return","Review receipt")).ok,true);
  state=await read();assert.equal(state.request.status,"returned");assert.equal((await submit(state)).ok,true);
  first=await read("first");assert.equal(first.request.cycle,3);
  await db.exec("UPDATE expenses SET screenshot='changed evidence' WHERE id='receipt-1'");
  assert.equal((await decide(first,"first")).ok,false);assert.equal((await read()).request.effectiveStatus,"reapproval_required");
  await db.exec("UPDATE expenses SET user_id='other' WHERE id='receipt-1'");assert.equal((await read("owner")).ok,false);assert.equal((await read("other")).ok,false);
  await db.exec("UPDATE expenses SET user_id='EMP-01' WHERE id='receipt-1'");
  await db.exec("UPDATE team_member_page_access SET is_enabled=false WHERE team_member_id='first' AND page_id=(SELECT id FROM app_pages WHERE page_key='expenses-users')");
  assert.equal(await access("first","review"),false);assert.equal((await read("first")).ok,false);
  await db.exec(migration);assert.equal(await access("owner"),true);assert.equal(await access("first","review"),false);
  await grant("owner",own,"own");assert.equal(await access("owner"),false);
  await db.exec("SET ROLE authenticated");await assert.rejects(access("other"),/permission denied/);
  await db.exec("RESET ROLE;SET ROLE anon");await assert.rejects(access("other"),/permission denied/);
 }finally{await db.close();}
});
