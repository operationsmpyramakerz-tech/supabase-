import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/2026-11-30-"+name+"-v1.sql",import.meta.url),"utf8");
const permissions=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");

test("Approval notifications: private, opt-in, sequential clock, outcomes, manager consent, stale and deduplication",async()=>{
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
     VALUES('projects-preparing','Projects Preparing','/next/projects-preparing','Operations',46,true,true,true),('expenses','Expenses','/next/expenses','Finance',47,true,true,true),('expenses-users','Expenses Users','/next/expenses/users','Finance',48,true,true,true),('event-requests','Event Requests','/next/events','Events',49,true,true,true),('event-calendar','Event Calendar','/next/events-calendar','Events',50,true,true,true),('events','Events','/events','Events',51,true,true,true);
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
   CREATE TABLE public.events(id uuid PRIMARY KEY,created_by_user_id text,status text,is_archived boolean DEFAULT false,created_at timestamptz DEFAULT now(),updated_at timestamptz,
    event_name text,event_code text,event_type text,event_type_custom text,organization_name text,contact_person text,contact_phone text,contact_email text,
    event_start_date timestamptz,event_end_date timestamptz,expected_attendees integer,audience text,venue_name text,venue_type text,governorate text,location_url text,
    venue_setup_time timestamptz,requires_power boolean,requires_internet boolean,requires_sound_system boolean,venue_notes text,
    transport_rate numeric,transport_calculation text,working_cost numeric,transport_cost numeric,total_cost numeric,operations_notes text,requester_name text,
    projects jsonb,marketing_materials jsonb,venue_requirements jsonb);
   INSERT INTO events(id,created_by_user_id,status,event_name,event_code,event_type,event_start_date,created_at,working_cost,transport_cost,total_cost,requester_name,projects,marketing_materials,venue_requirements) VALUES
    ('11111111-1111-4111-8111-111111111111','owner','submitted','Tech Day','EVT-1','tech_day','2026-12-15T09:00Z','2026-11-22T10:00Z',120.123,50.25,170.373,'Owner','[{"title":"Laser","quantity":1,"workingCost":120.123,"notes":"80%"}]','[]','[]'),
    ('22222222-2222-4222-8222-222222222222','other','in_progress','Other event','EVT-2','seminar','2026-12-15T09:00Z','2026-11-22T10:00Z',0,0,0,'Other','[]','[]','[]'),
    ('33333333-3333-4333-8333-333333333333','missing','submitted','Unknown owner','EVT-3','seminar','2026-12-15T09:00Z','2026-11-22T10:00Z',0,0,0,'Owner','[]','[]','[]'),
    ('44444444-4444-4444-8444-444444444444','owner','cancelled','Cancelled','EVT-4','seminar','2026-12-15T09:00Z','2026-11-22T10:00Z',0,0,0,'Owner','[]','[]','[]');
   `);
  await db.exec(permissions);
  await db.exec(readFileSync(new URL("../PURCHASE_REQUISITION_SAVE_v255.sql",import.meta.url),"utf8"));
  for(const file of ["signature-foundation","approval-engine","signature-approval-settings","orders-review-sign-approve","orders-review-pdf-signatures","approval-page-access","pr-approval-pilot","maintenance-report-approval","preparing-stage-approval","expense-settlement-approval","event-confirmation-approval"])await db.exec(sql(file));
  const migration=sql("approval-notifications");
  await db.exec(migration);await db.exec(migration);
  assert.equal((await db.query("SELECT count(*)::int n FROM team_member_page_access")).rows[0].n,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM erp_approvals_private.notification_settings")).rows[0].n,0);
  const call=async(fn,args=[])=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const notice=(fn,...args)=>call("erp_approval_notification_"+fn+"_v1",args);
  const grant=async(id,keys)=>db.query("SELECT * FROM public.erp_replace_member_feature_grants($1,$2,true)",[id,JSON.stringify(keys.map(key=>({key,allowed:true,scope:"all"})))]);
  const base=["account.view","notifications.view","notifications.preferences"],source=["events.requests.view","events.requests.pdf"];
  const ownerKeys=[...base,...source,"events.requests.edit"],signerKeys=[...base,...source,"events.requests.workflow"];
  const enable=(member,key,level="edit")=>db.query("INSERT INTO team_member_page_access SELECT $1,id,$3,true FROM app_pages WHERE page_key=$2 ON CONFLICT(team_member_id,page_id) DO UPDATE SET access_level=excluded.access_level,is_enabled=true",[member,key,level]);
  for(const [member,keys] of [["owner",ownerKeys],["first",signerKeys],["second",signerKeys],["other",base],["admin",[...base,"account.signature_settings_manage"]]]){
   await grant(member,keys);
   assert.equal(await notice("access",member),false);
   await enable(member,"approvals-center");
   assert.equal(await notice("access",member),false);
   await enable(member,"approval-notifications");
   assert.equal(await notice("access",member),true);
   assert.equal((await notice("settings",member)).settings.enabled,false);
  }
  for(const who of ["owner","first","second"]){await enable(who,"event-requests");await enable(who,"event-confirmation-approvals");}
  await enable("admin","approval-settings");
  assert.equal((await notice("settings","first")).canManage,false);
  assert.equal((await notice("settings","first")).members.length,0);
  assert.equal((await notice("settings","admin")).canManage,true);
  assert.equal((await notice("manager","first","first","other")).ok,false);
  assert.equal((await notice("manager","admin","first","first")).ok,false);
  assert.equal((await notice("manager","admin","first","other")).ok,true);
  const save=(id,enabled=true,{inApp=true,push=false,email=false,reminder=24,escalation=48,share=false,receive=false}={})=>notice("save",id,enabled,inApp,push,email,reminder,escalation,share,receive);
  await enable("second","approval-notifications","view");assert.equal((await save("second")).ok,false);await enable("second","approval-notifications");
  assert.equal((await save("first",true,{inApp:false})).ok,false);
  assert.equal((await save("first",true,{reminder:48,escalation:48})).ok,false);
  const event="11111111-1111-4111-8111-111111111111";
  const read=(actor="owner")=>call("erp_event_confirmation_approval_v1",[event,actor,actor,"read",null,null,null,null,null,false]);
  const submit=(state)=>call("erp_event_confirmation_approval_v1",[event,"owner","Owner","submit",state.request?.id??null,state.currentRevision,null,null,null,true]);
  const sign=(state,actor,decision="approve",reason=null)=>call("erp_event_confirmation_approval_v1",[event,actor,actor,"decide",state.request.id,state.currentRevision,decision==="approve"?state.signatureVersion:null,decision,reason,true]);
  const config=await call("erp_approval_settings_save_v1",["admin","Admin","events.confirmation",null,true,"sequential",JSON.stringify([{memberId:"first",label:"First"},{memberId:"second",label:"Second"}])]);
  assert.equal(config.ok,true,JSON.stringify(config));
  assert.equal((await submit(await read())).ok,true);
  // Nothing sends merely because approval exists or the page was granted.
  assert.equal((await notice("plan")).created,0);assert.deepEqual(await notice("claim",8),[]);
  assert.equal((await save("owner")).ok,true);
  assert.equal((await save("first",true,{push:true,email:true,share:true})).ok,true);
  assert.equal((await save("second")).ok,true);
  assert.equal((await save("other",true,{receive:true})).ok,true);
  assert.equal((await notice("plan")).created,3);
  assert.equal((await notice("plan")).created,0);
  const claim=()=>notice("claim",12);
  const current=e=>notice("current",e.id,e.lease_token);
  const finish=(e,outcome="sent")=>notice("finish",e.id,e.lease_token,outcome);
  const pending=await claim();assert.equal(pending.length,3);
  assert.deepEqual(await claim(),[]);
  assert.equal((await notice("current",pending[0].id,"00000000-0000-0000-0000-000000000000")).ok,false);
  for(const e of pending){const n=await current(e);assert.equal(n.ok,true,JSON.stringify(n));assert.equal(n.recipient,"first");assert.equal(n.title,"Approval requested");assert.equal(n.channel,e.channel);assert.ok(!JSON.stringify(n).includes("document"));assert.equal(await finish(e),true);assert.equal(await finish(e),false);}
  assert.equal((await notice("plan")).created,0);
  const req=(await read()).request.id;
  await db.query("UPDATE erp_approvals_private.requests SET created_at=clock_timestamp()-interval '60 hours' WHERE id=$1",[req]);
  await db.exec("UPDATE erp_approvals_private.notification_settings SET activated_at=clock_timestamp()-interval '60 hours'");
  await save("other",true,{receive:false});
  assert.equal((await notice("plan")).created,3); // manager did not opt in
  await save("other",true,{receive:true});
  assert.equal((await notice("plan")).created,1); // explicit manager escalation
  const late=await claim();assert.equal(late.length,4);
  const notices=await Promise.all(late.map(current));
  assert.equal(notices.filter(n=>n.title==="Approval reminder").length,3);
  const escalated=notices.find(n=>n.recipient==="other");assert.equal(escalated.title,"Overdue approval · Manager follow-up");assert.equal(escalated.url,"/next/approvals/notifications");assert.ok(escalated.body.includes("First"));assert.ok(!JSON.stringify(escalated).includes(event));
  assert.equal((await read("other")).ok,false); // manager has no ERP source access or sign authority
  await save("first",true,{push:true,email:true,share:true,escalation:96});
  assert.equal((await current(late[notices.findIndex(n=>n.recipient==="other")])).defer,true);
  await save("first",true,{push:true,email:true,share:true});
  const pixel=Buffer.alloc(SIGNATURE_PIXELS);
  for(let x=40;x<400;x++){const y=75+Math.floor(Math.sin(x/15)*20);for(let i=0;i<4;i++)pixel[(y+i)*SIGNATURE_WIDTH+x]=255;}
  const image=encodeSignaturePng(pixel.toString("base64"));
  for(const member of ["first","second"])assert.equal((await call("erp_signature_save_v1",[member,null,image.png,image.digest,"draw"])).ok??true,true);
  assert.equal((await sign(await read("first"),"first")).ok,true);
  for(const e of late){assert.equal((await current(e)).ok,false);assert.equal(await finish(e,"skipped"),true);}
  assert.equal((await notice("plan")).created,1);
  const second=await claim();assert.equal(second.length,1);const n=await current(second[0]);assert.equal(n.recipient,"second");assert.equal(n.title,"Approval requested");
  assert.equal(await finish(second[0]),true);
  assert.equal((await notice("plan")).created,0); // 60 hour old request is not a 60 hour old second turn
  assert.equal((await sign(await read("second"),"second")).ok,true);
  assert.equal((await notice("plan")).created,1);
  const outcome=await claim();assert.equal(outcome.length,1);assert.equal((await current(outcome[0])).title,"Approval completed");assert.equal((await current(outcome[0])).recipient,"owner");assert.equal(await finish(outcome[0]),true);
  assert.equal((await notice("plan")).created,0);
  assert.equal((await db.query("SELECT status FROM events WHERE id=$1",[event])).rows[0].status,"submitted");
  // Revised material starts a new cycle. Cancellation and permission revocation
  // invalidate queued notices without changing the approval or operation itself.
  await db.query("UPDATE events SET total_cost=175 WHERE id=$1",[event]);assert.equal((await submit(await read())).ok,true);
  assert.equal((await notice("plan")).created,3);const stale=await claim();assert.equal(stale.length,3);
  await db.query("UPDATE events SET total_cost=176 WHERE id=$1",[event]);for(const e of stale){assert.equal((await current(e)).ok,false);await finish(e,"skipped");}
  assert.equal((await submit(await read())).ok,true);assert.equal((await notice("plan")).created,3);
  const revoked=await claim();await db.exec("UPDATE team_member_page_access SET is_enabled=false WHERE team_member_id='first' AND page_id=(SELECT id FROM app_pages WHERE page_key='approval-notifications')");
  for(const e of revoked){assert.equal((await current(e)).ok,false);await finish(e,"skipped");}
  await enable("first","approval-notifications");
  assert.equal((await sign(await read("first"),"first","return","Revise budget")).ok,true);
  assert.equal((await notice("plan")).created,1);const returned=await claim();assert.equal((await current(returned[0])).title,"Approval returned for revision");await finish(returned[0]);
  assert.equal((await submit(await read())).ok,true);assert.equal((await notice("plan")).created,3);
  const rejectQueue=await claim();assert.equal((await sign(await read("first"),"first","reject","Rejected")).ok,true);
  for(const e of rejectQueue){assert.equal((await current(e)).ok,false);await finish(e,"skipped");}
  assert.equal((await notice("plan")).created,1);const rejected=await claim();assert.equal((await current(rejected[0])).title,"Approval rejected");
  assert.equal(await finish(rejected[0],"defer"),true);
  assert.deepEqual(await claim(),[]);await db.exec("UPDATE erp_approvals_private.notification_outbox SET next_attempt_at=clock_timestamp()-interval '1 minute' WHERE state='pending'");
  const retried=await claim();assert.equal(retried.length,1);assert.notEqual(retried[0].lease_token,rejected[0].lease_token);assert.equal(await finish(retried[0]),true);
  const count=(await db.query("SELECT count(*)::int n FROM erp_approvals_private.notification_outbox")).rows[0].n;
  await db.exec(migration);assert.equal((await db.query("SELECT count(*)::int n FROM erp_approvals_private.notification_outbox")).rows[0].n,count);
  assert.equal((await notice("settings","first")).settings.enabled,true);
  assert.equal((await notice("plan")).created,0);
  // Every previously integrated module uses its actual canonical source
  // adapter. All seven additional action keys share the same private worker.
  await db.exec(`INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar) VALUES
   ('orders-review','Orders Review','/next/orders-review','Orders',1,true,true,true),('current-orders','Current Orders','/next/orders','Orders',2,true,true,true),
   ('operations-orders','Operations Orders','/next/operations-orders','Orders',3,true,true,true),('maintenance-orders','Maintenance Orders','/next/maintenance-orders','Orders',4,true,true,true);
   INSERT INTO orders(order_number,order_type,team_member_id,product_name,quantity_requested,sv_approval,status,notion_created_time,repair_action) VALUES
   (10,'Request Products','owner','Motor',2,NULL,'Under Supervision',now(),null),
   (11,'Withdraw Products','owner','Cable',2,NULL,'Under Supervision',now(),null),
   (12,'Request Maintenance','owner','Laser',1,NULL,'Under Supervision',now(),null),
   (13,'Request Products','owner','Motor',2,'Approved','In progress',now(),null),
   (14,'Request Maintenance','owner','Laser',1,'Approved','In progress',now(),'Tested 80%');
   INSERT INTO erp_purchase_requisitions(order_key,order_numbers,form_data) VALUES ('ORD-13',ARRAY[13::bigint],'{"prNumber":"PR-101","items":[{"sourceRowId":"4","description":"Motor","quantity":"2"}]}');
   INSERT INTO team_member_sv_schools VALUES ('first','owner');`);
  const common=["orders.operations.view","orders.operations.export","orders.maintenance.view","orders.maintenance.details","orders.maintenance.export","preparing.view","preparing.stage_update","preparing.warehouse_receive"];
  await grant("owner",[...ownerKeys,...common,"orders.my.view","orders.my.view_details","expenses.view","expenses.settle","expenses.export","expenses.screenshot"]);
  await grant("first",[...signerKeys,...common,"orders.review.view","orders.review.view_details","orders.review.approve","orders.review.bulk_approve","expenses.users.view","expenses.users.export"]);
  for(const member of ["first","owner"])for(const page of ["orders-review","current-orders","operations-orders","maintenance-orders","pr-electronic-approval","maintenance-report-approval","projects-preparing","preparing-stage-approvals","expense-settlement-approvals","expenses","expenses-users"])await enable(member,page);
  const targets=[
   ["orders.review.request_products","order:10","erp_approvals_private.review_source_v1('10')->'document'"],
   ["orders.review.withdraw_products","order:11","erp_approvals_private.review_source_v1('11')->'document'"],
   ["orders.review.request_maintenance","order:12","erp_approvals_private.review_source_v1('12')->'document'"],
   ["orders.operations.purchase_requisition","pr:13","erp_approvals_private.pr_source_v1('13')"],
   ["orders.maintenance.close","maintenance-report:14","erp_approvals_private.maintenance_report_source_v1('14')"],
   ["preparing.stage_close","stage-closure:11111111-1111-4111-8111-111111111111:testing","erp_approvals_private.preparing_stage_approval_source_v1('11111111-1111-4111-8111-111111111111','testing')"],
   ["expenses.settlement","expense-settlement:receipt-1","erp_approvals_private.expense_settlement_source_v1('receipt-1')"]
  ];
  for(const [action,subject,expression] of targets){
   const doc=(await db.query("SELECT "+expression+" AS doc")).rows[0].doc;assert.ok(doc,action);
   const started=await call("erp_approval_start_v1",[action,subject,"owner","owner","Owner",JSON.stringify(doc),JSON.stringify({mode:"single",approvers:[{memberId:"first",label:"First"}]}),null,"submit"]);
   assert.equal(started.ok,true,JSON.stringify(started));
   const check=async member=>(await db.query("SELECT erp_approvals_private.notification_source_v1(r,$3,true) AS ok FROM erp_approvals_private.requests r WHERE r.action_key=$1 AND r.subject_key=$2 AND r.superseded_at IS NULL",[action,subject,member])).rows[0].ok;
   assert.equal(await check("first"),true,action);assert.equal(await check("other"),false,action);
  }
  assert.equal((await notice("plan")).created,21);
  let delivered=0;for(let i=0;i<3;i++){for(const e of await claim()){const n=await current(e);assert.equal(n.ok,true,JSON.stringify(n));assert.equal(n.recipient,"first");assert.equal(n.title,"Approval requested");await finish(e);delivered++;}}assert.equal(delivered,21);
  assert.equal((await notice("plan")).created,0);
  await db.exec("SET ROLE authenticated");await assert.rejects(notice("plan"),/permission denied/);await assert.rejects(notice("settings","first"),/permission denied/);
  await db.exec("RESET ROLE;SET ROLE anon");await assert.rejects(notice("claim",12),/permission denied/);
 }finally{await db.close();}
});
