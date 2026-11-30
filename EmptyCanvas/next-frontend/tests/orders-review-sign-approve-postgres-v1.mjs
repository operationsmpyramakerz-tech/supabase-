import test from "node:test";
import assert from "node:assert/strict";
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
 }finally{await db.close();}
});
