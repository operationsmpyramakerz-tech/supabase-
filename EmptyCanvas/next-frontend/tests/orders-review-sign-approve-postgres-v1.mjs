import test from "node:test";
import assert from "node:assert/strict";
import {buildAtomicOrderActionRequest} from "../lib/order-atomic-policy.mjs";
import {readFileSync} from "node:fs";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
const permissions=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");
test("Orders Review pilot: automatic enrollment, atomic approval, history, gates and legacy isolation",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE TABLE public.team_members(id text PRIMARY KEY,name text,is_active boolean DEFAULT true);
   CREATE TABLE public.team_member_sv_schools(team_member_id text,visible_team_member_id text);
   CREATE TABLE public.orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,order_number bigint,
    order_type text,team_member_id text,team_member_name text,product_id text,product_name text,
    unit_price numeric,quantity_requested numeric,quantity_edited_by_supervisor numeric,
    quantity_received_by_operations numeric DEFAULT 0,quantity_remaining numeric DEFAULT 0,
    status text DEFAULT 'Under Supervision',sv_approval text,rejected_reason text,
    issue_description text,reason text,order_receipt jsonb,person_received_by_operations text);
   INSERT INTO team_members(id,name) VALUES('owner','Owner'),('first','First'),('second','Second'),('other','Other'),('admin','Admin');
   INSERT INTO team_member_sv_schools VALUES('first','owner'),('second','owner'),('other','owner');
   INSERT INTO orders(order_number,order_type,team_member_id,product_name,quantity_requested) VALUES
     (1,'Request Products','owner','Old pending',2),
     (2,'Request Products','owner','Old approved',2);
   UPDATE orders SET sv_approval='Approved',status='In progress' WHERE order_number=2;`);
  await db.exec(permissions);
  for(const file of ["signature-foundation","approval-engine","signature-approval-settings"])await db.exec(sql("2026-11-30-"+file+"-v1.sql"));
  const calls=async(fn,args)=>(await db.query("SELECT public."+fn+"("+args.map((_,i)=>"$"+(i+1)).join(",")+") AS result",args)).rows[0].result;
  const grant=async(id,keys)=>db.query("SELECT * FROM public.erp_replace_member_feature_grants($1,$2,true)",[id,JSON.stringify(keys.map(key=>({key,allowed:true,scope:"all"})))]);
  const review=["orders.review.view","orders.review.view_details","orders.review.approve","orders.review.bulk_approve"];
  await grant("first",review); await grant("second",review);await grant("other",review);
  await grant("owner",["orders.my.view","orders.my.view_details","orders.my.edit"]);
  await grant("admin",["account.view","account.signature_settings_manage"]);
  const actions=["orders.review.request_products","orders.review.withdraw_products","orders.review.request_maintenance"];
  const types=["Request Products","Withdraw Products","Request Maintenance"];
  const people=[{memberId:"first",label:"First"},{memberId:"second",label:"Second"}];
  const policy=(key,revision,required,mode)=>calls("erp_approval_settings_save_v1",["admin","Admin",key,revision,required,mode,JSON.stringify(people)]);
  const initial=await policy(actions[0],null,true,"sequential");assert.equal(initial.ok,true,JSON.stringify(initial));
  const migration=sql("2026-11-30-orders-review-sign-approve-v1.sql");
  await db.exec(migration);await db.exec(migration);
  const insert=async(n,type=types[0])=>db.query("INSERT INTO orders(order_number,order_type,team_member_id,product_name,quantity_requested) VALUES ($1,$2,'owner','Motor',2),($1,$2,'owner','Cable',3)",[n,type]);
  const adapter=(n,key,actor,op="read",req=null,rev=null,sig=null,decision=null,reason=null,confirmed=false)=>calls("erp_orders_review_sign_v1",[String(n),key,actor,actor,op,req,rev,sig,decision,reason,confirmed,true,true]);
  const read=(n,actor="first",key=actions[0])=>adapter(n,key,actor);
  const act=(n,p,actor,decision="approve",reason=null,confirmed=true,key=actions[0])=>adapter(n,key,actor,"decide",p.request.id,p.request.documentRevision,p.signatureVersion,decision,reason,confirmed);
  const status=async n=>(await db.query("SELECT DISTINCT sv_approval,status FROM orders WHERE order_number=$1 AND status<>'Archive'",[n])).rows;
  const pixel=Buffer.alloc(SIGNATURE_PIXELS);
  for(let x=40;x<400;x++){const y=75+Math.floor(Math.sin(x/15)*20);for(let i=0;i<4;i++)pixel[(y+i)*SIGNATURE_WIDTH+x]=255;}
  const image=encodeSignaturePng(pixel.toString("base64"));
  for(const member of ["first","second"])assert.equal((await calls("erp_signature_save_v1",[member,null,image.png,image.digest,"draw"])).ok??true,true);
  assert.equal((await read(1)).legacy,true);assert.equal((await read(2)).legacy,true);
  await db.exec("UPDATE orders SET sv_approval='Approved',status='In progress' WHERE order_number=1");
  await insert(3,types[1]);assert.equal((await read(3,"first",actions[1])).legacy,true);
  await insert(4);let p=await read(4);assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.request.requiredCount,2);assert.equal(p.request.status,"pending");assert.equal(p.document.items.length,2);assert.equal(p.canAct,true);assert.equal((await read(4,"second")).canAct,false);assert.equal((await read(4,"other")).restricted,true);
  await assert.rejects(db.exec("UPDATE orders SET sv_approval='Approved',status='In progress' WHERE order_number=4"),/Sign & Approve/);
  await assert.rejects(db.exec("UPDATE orders SET quantity_received_by_operations=1 WHERE order_number=4"),/Sign & Approve/);
  assert.equal((await act(4,p,"first","approve",null,false)).code,"confirmation_required");
  assert.equal((await act(4,p,"first")).status,"pending");
  assert.deepEqual(await status(4),[{sv_approval:null,status:"Under Supervision"}]);
  let second=await read(4,"second");assert.equal(second.canAct,true);
  await db.exec("UPDATE orders SET quantity_requested=9 WHERE order_number=4 AND product_name='Motor'");
  p=await read(4);assert.equal(p.request.cycle,2);assert.equal(p.request.approvedCount,0);
  assert.notEqual((await act(4,second,"second")).ok,true);
  assert.equal((await act(4,p,"first","return","Please correct quantity")).status,"returned");
  assert.equal((await read(4,"owner")).canResubmit,true);
  await db.exec("UPDATE orders SET quantity_requested=4 WHERE order_number=4 AND product_name='Motor'");
  let own=await read(4,"owner");
  assert.equal((await adapter(4,actions[0],"owner","resubmit",own.request.id,own.currentRevision,null,null,null,true)).status,"pending");
  p=await read(4);assert.equal(p.request.cycle,3);
  // Disabling the setting does not remove the workflow already enrolled.
  assert.equal((await policy(actions[0],initial.rule.revision,false,"sequential")).ok,true);
  await insert(5);assert.equal((await read(5)).legacy,true);
  assert.equal((await act(4,p,"first")).status,"pending");
  second=await read(4,"second");
  await db.exec("DELETE FROM team_member_sv_schools WHERE team_member_id='second'");
  assert.notEqual((await act(4,second,"second")).ok,true);
  await db.exec("INSERT INTO team_member_sv_schools VALUES('second','owner')");
  assert.equal((await act(4,second,"second")).status,"approved");
  assert.deepEqual(await status(4),[{sv_approval:"Approved",status:"In progress"}]);
  await assert.rejects(db.exec("UPDATE orders SET sv_approval='Rejected' WHERE order_number=4"),/Sign & Approve/);
  await db.exec("UPDATE orders SET reason='New material' WHERE order_number=4");
  p=await read(4);assert.equal(p.request.cycle,4);assert.equal(p.request.approvedCount,0);
  assert.deepEqual(await status(4),[{sv_approval:null,status:"Under Supervision"}]);
  assert.equal((await act(4,p,"first")).status,"pending");
  assert.equal((await act(4,await read(4,"second"),"second")).status,"approved");
  await db.exec("UPDATE orders SET quantity_received_by_operations=1 WHERE order_number=4");
  await assert.rejects(db.exec("UPDATE orders SET quantity_requested=10 WHERE order_number=4"),/fulfillment activity/);
  await assert.rejects(db.exec("DELETE FROM orders WHERE order_number=4"),/Use Archive/);
  for (const [i,mode] of [[1,"single"],[2,"parallel"]]){
   assert.equal((await policy(actions[i],null,true,mode)).ok,true);await insert(8+i,types[i]);
   const q=await read(8+i,"first",actions[i]);assert.equal(q.request.mode,mode);
   if(i===1){assert.equal((await act(9,q,"first","reject","Not needed",true,actions[i])).status,"rejected");assert.deepEqual(await status(9),[{sv_approval:"Rejected",status:"In progress"}]);}
   else {assert.equal((await act(10,q,"first","approve",null,true,actions[i])).status,"pending");assert.equal((await act(10,await read(10,"second",actions[i]),"second","approve",null,true,actions[i])).status,"approved");}
  }
  const reserve=()=>calls("erp_reserve_order_number_v1",[]);
  assert.equal((await reserve()).number,"11");
  const reserved=(await reserve()).number;assert.equal(reserved,"12");
  await insert(Number(reserved),types[2]);
  await db.exec("DELETE FROM orders WHERE order_number=12");
  assert.equal((await reserve()).number,"13");
  await assert.rejects(insert(12,types[2]),/reserved by an earlier approval/);
  await insert(13,types[2]);
  await assert.rejects(db.exec("UPDATE orders SET order_number=13 WHERE order_number=3"),/Cannot move/);
  let current=await read(13,"first",actions[2]);assert.equal((await act(13,current,"first","approve",null,true,actions[2])).status,"pending");
  await assert.rejects(db.exec("DELETE FROM orders WHERE order_number=13"),/Use Archive/);
  // A source constraint failure rolls back the decision itself.
  await db.exec("ALTER TABLE orders ADD CONSTRAINT test_atomic CHECK (order_number<>13 OR status<>'In progress')");
  current=await read(13,"second",actions[2]);
  await assert.rejects(act(13,current,"second","approve",null,true,actions[2]),/test_atomic/);
  const still=await read(13,"second",actions[2]);assert.equal(still.request.status,"pending");assert.equal(still.request.approvedCount,1);
  await db.exec("ALTER TABLE orders DROP CONSTRAINT test_atomic");
  assert.equal((await act(13,still,"second","approve",null,true,actions[2])).status,"approved");
  await db.exec("SET ROLE anon");await assert.rejects(reserve(),/permission denied/);await assert.rejects(read(4),/permission denied/);await db.exec("RESET ROLE; SET ROLE authenticated");await assert.rejects(read(4),/permission denied/);await db.exec("RESET ROLE; SET ROLE service_role");assert.equal((await read(4)).ok,true);
  await assert.rejects(db.query("SELECT * FROM erp_approvals_private.requests"),/permission denied/);
  // The authorized deletion migration must keep all prior approval protections.
  await db.exec("RESET ROLE");
  await db.exec(sql("ERP_Phase2Q3F_Atomic_Order_Actions.sql"));
  // Install the same downstream history/handoff triggers used by the ERP.
  await db.exec("CREATE TABLE public.app_pages(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,page_key text UNIQUE,page_name text,route_path text,module_name text,sort_order integer,is_active boolean,is_assignable boolean,visible_in_sidebar boolean); CREATE TABLE public.team_member_page_access(team_member_id text,page_id bigint,is_enabled boolean,access_level text)");
  for(const name of ["2026-12-01-order-accounts-warehouse-handoff-v1.sql","2026-12-01-order-handoff-delivered-history-v2.sql","2026-12-02-order-history-timeline-v1.sql","2026-12-02-order-history-actors-archive-v4.sql"]) await db.exec(sql(name));
  await db.exec("UPDATE orders SET status='Archive' WHERE order_number=4; INSERT INTO erp_order_history_private.operations_events(order_number,action,actor_id,actor_name) VALUES ('4','archived','first','First')");
  const deleteMigration=sql("2026-12-02-authorized-signed-order-delete-v1.sql");
  await db.exec(deleteMigration);await db.exec(deleteMigration);
  await grant("first",[...review,"orders.operations.view","orders.operations.delete","orders.maintenance.view","orders.maintenance.delete"]);
  await grant("other",[...review,"orders.operations.view","orders.operations.edit"]);
  const snapshot=async n=>{
    const rows=(await db.query("SELECT jsonb_agg(to_jsonb(o)) AS rows FROM orders o WHERE order_number=$1",[n])).rows[0].rows;
    return buildAtomicOrderActionRequest({action:"delete",rows,ids:rows.map(r=>r.id),orderNumber:n});
  };
  const deletion=(r,actor="first",permission="orders.operations.delete",atomic=false)=>calls("erp_order_authorized_delete_v1",[r.p_order_number,r.p_ids,JSON.stringify(r.p_expected),actor,actor,permission,atomic]);
  const count=async n=>Number((await db.query("SELECT count(*) AS n FROM orders WHERE order_number=$1",[n])).rows[0].n);
  const decisions=async n=>Number((await db.query("SELECT count(*) AS n FROM erp_approvals_private.decisions d JOIN erp_approvals_private.requests r ON r.id=d.request_id WHERE r.subject_key=('order:'||$1)",[String(n)])).rows[0].n);
  const full=await snapshot(4);
  await assert.rejects(db.exec("DELETE FROM orders WHERE order_number=4"),/authorized Delete/);
  await assert.rejects(deletion(full,"other"),/Explicit Delete permission/);
  await assert.rejects(deletion(full,"first","orders.maintenance.delete"),/Maintenance scope/);
  const incomplete={...full,p_ids:full.p_ids.slice(0,1),p_expected:{[full.p_ids[0]]:full.p_expected[full.p_ids[0]]}};
  await assert.rejects(deletion(incomplete),/snapshot changed/);
  await assert.rejects(deletion({...full,p_expected:{...full.p_expected,[full.p_ids[0]]:{...full.p_expected[full.p_ids[0]],status:"In progress"}}}),/snapshot changed/);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(deletion(full),/permission denied/);
  await db.exec("RESET ROLE; SET ROLE service_role");
  await assert.rejects(db.query("SELECT * FROM erp_approvals_private.order_delete_context_v1"),/permission denied/);
  await assert.rejects(calls("erp_atomic_order_action",[full.p_order_number,full.p_ids,"delete",JSON.stringify(full.p_expected)]),/authorized Delete/);
  await db.exec("RESET ROLE");
  assert.equal(await count(4),2);
  await db.exec("INSERT INTO public.erp_member_feature_grants(team_member_id,permission_key,is_allowed,data_scope) VALUES ('first','orders.operations.__scoped',true,'all'); UPDATE public.erp_member_feature_grants SET data_scope='own' WHERE team_member_id='first' AND permission_key='orders.operations.delete'");
  await assert.rejects(deletion(full),/scope is not allowed/);
  await db.exec("UPDATE public.erp_member_feature_grants SET data_scope='team' WHERE team_member_id='first' AND permission_key='orders.operations.delete'; CREATE TABLE public.erp_member_scope_team_links(manager_member_id text,visible_member_id text)");
  await assert.rejects(deletion(full),/scope is not allowed/);
  await db.exec("INSERT INTO public.erp_member_scope_team_links VALUES ('first','owner')");
  const before=await decisions(4);assert.ok(before>0);
  await db.exec("SET ROLE service_role");
  assert.deepEqual(await deletion(full),{ok:true,affected:2,historyRecorded:true});
  await db.exec("RESET ROLE");
  assert.equal(await count(4),0);
  assert.equal(await decisions(4),before);
  assert.equal(Number((await db.query("SELECT count(*) AS n FROM erp_order_history_private.operations_events WHERE order_number='4' AND action='archived'")).rows[0].n),1);
  assert.deepEqual(await deletion(await snapshot(9),"first","orders.operations.delete",true),{ok:true,affected:2,historyRecorded:true});
  assert.equal(await count(9),0);
  await insert(14,types[2]);
  assert.equal((await act(14,await read(14,"first",actions[2]),"first","approve",null,true,actions[2])).status,"pending");
  await assert.rejects(db.exec("DELETE FROM orders WHERE order_number=14"),/authorized Delete/);
  assert.deepEqual(await deletion(await snapshot(14),"first","orders.maintenance.delete"),{ok:true,affected:2,historyRecorded:true});
  assert.equal(await count(14),0);
  assert.equal(await count(13),2);
  assert.equal(Number((await db.query("SELECT count(*) AS n FROM erp_approvals_private.order_delete_context_v1")).rows[0].n),0);
  const audits=(await db.query("SELECT order_number,actor_member_id,approval_protected FROM erp_approvals_private.order_delete_audit_v1 ORDER BY id")).rows;
  assert.deepEqual(audits,[{order_number:"4",actor_member_id:"first",approval_protected:true},{order_number:"9",actor_member_id:"first",approval_protected:true},{order_number:"14",actor_member_id:"first",approval_protected:true}]);

 }finally{await db.close();}
});
