import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");
const sql=name=>readFileSync(new URL("../sql/"+name,import.meta.url),"utf8");
const permissions=readFileSync(new URL("../../supabase_erp_advanced_feature_permissions_phase2.sql",import.meta.url),"utf8");
test("Order PDF certificate: exact material, completed cycles, historical ink and private RPC",async()=>{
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
  const pdfMigration=sql("2026-11-30-orders-review-pdf-signatures-v1.sql");
  await db.exec(pdfMigration);await db.exec(pdfMigration);
  const raw=async n=>(await db.query("SELECT to_jsonb(o) AS row FROM orders o WHERE order_number=$1 ORDER BY id",[n])).rows.map(x=>x.row);
  const certificate=async(n,key=actions[0],rows=null,owner="owner",scope="operations",actor="first")=>calls("erp_order_review_pdf_certificate_v1",[String(n),owner,key,JSON.stringify(rows||await raw(n)),scope,actor]);
  assert.equal(await certificate(2),null,"legacy Approved is not signed");
  await insert(4);assert.equal(await certificate(4),null,"pending");
  let first=await read(4);
  assert.equal((await act(4,first,"first")).status,"pending");
  assert.equal(await certificate(4),null,"partial sequential");
  assert.equal((await act(4,await read(4,"second"),"second")).status,"approved");
  const oldRows=await raw(4);
  const signed=await certificate(4);assert.ok(signed,JSON.stringify(signed));
  assert.equal(signed.mode,"sequential");assert.equal(signed.cycle,1);
  assert.equal(signed.signatures.length,2);assert.equal(signed.signatures[0].png,image.png);
  assert.equal(signed.signatures[0].digest,image.digest);
  assert.equal(signed.signatures[0].name,"first");
  assert.equal(await certificate(4,actions[0],[oldRows[0]]),null,"subset");
  assert.equal(await certificate(4,actions[0],[oldRows[0],oldRows[0]]),null,"duplicates");
  assert.equal(await certificate(4,actions[0],[{...oldRows[0],quantity_requested:999},oldRows[1]]),null,"different material");
  assert.equal(await certificate(4,actions[1]),null,"other action");
  assert.equal(await certificate(4,actions[0],null,"other"),null,"other owner");
  const newPixel=Buffer.from(pixel);newPixel.fill(255,60*SIGNATURE_WIDTH+60,60*SIGNATURE_WIDTH+160);
  const newImage=encodeSignaturePng(newPixel.toString("base64"));
  const replaced=await calls("erp_signature_save_v1",["first",signed.signatures[0].version,newImage.png,newImage.digest,"draw"]);
  assert.notEqual(replaced.version,signed.signatures[0].version);
  assert.deepEqual(await certificate(4),signed,"old signature survives replacement");
  await db.exec("UPDATE orders SET reason='Revised material' WHERE order_number=4");
  assert.equal(await certificate(4,actions[0],oldRows),null,"superseded revision");
  assert.equal(await certificate(4),null,"new cycle pending");
  assert.equal((await act(4,await read(4),"first")).status,"pending");
  assert.equal((await act(4,await read(4,"second"),"second")).status,"approved");
  const newer=await certificate(4);assert.equal(newer.cycle,2);
  assert.equal(newer.signatures[0].version,replaced.version);
  assert.equal(newer.signatures[0].digest,newImage.digest);
  assert.equal(await certificate(4,actions[0],oldRows),null,"stale report after new approval");
  // Fulfillment is not approval material; later fulfillment alone retains original approval.
  await db.exec("UPDATE orders SET quantity_received_by_operations=1 WHERE order_number=4");
  assert.deepEqual(await certificate(4),newer);
  // Archiving removes the active material from this certificate scope.
  await db.exec("UPDATE orders SET status='Archive' WHERE order_number=4");
  assert.equal(await certificate(4),null);
  for(const [i,mode] of [[1,"single"],[2,"parallel"]]){
   assert.equal((await policy(actions[i],null,true,mode)).ok,true);
   await insert(10+i,types[i]);const n=10+i;
   assert.equal(await certificate(n,actions[i]),null);
   assert.equal((await act(n,await read(n,"first",actions[i]),"first","approve",null,true,actions[i])).status,mode==="single"?"approved":"pending");
   if(mode==="parallel"){
    assert.equal(await certificate(n,actions[i]),null);
    assert.equal((await act(n,await read(n,"second",actions[i]),"second","approve",null,true,actions[i])).status,"approved");
   }
   const result=await certificate(n,actions[i]);assert.equal(result.mode,mode);
   assert.equal(result.signatures.length,mode==="single"?1:2);
  }
  await insert(15,types[1]);
  assert.equal((await act(15,await read(15,"first",actions[1]),"first","reject","No",true,actions[1])).status,"rejected");
  assert.equal(await certificate(15,actions[1]),null);
  const eligibleRows=await raw(11);
  assert.ok(await certificate(11,actions[1],eligibleRows,"owner","review","first"));
  assert.equal(await certificate(11,actions[1],eligibleRows,"owner","review","admin"),null);
  await db.exec("DELETE FROM team_member_sv_schools WHERE team_member_id='first'");
  assert.equal(await certificate(11,actions[1],eligibleRows,"owner","review","first"),null);
  assert.equal(await certificate(11,actions[1],eligibleRows,"owner","unsupported","first"),null);
  await db.exec("SET ROLE anon");
  await assert.rejects(certificate(11,actions[1],eligibleRows),/permission denied/);
  await db.exec("RESET ROLE; SET ROLE authenticated");
  await assert.rejects(certificate(11,actions[1],eligibleRows),/permission denied/);
  await db.exec("RESET ROLE; SET ROLE service_role");
  assert.equal((await certificate(11,actions[1],eligibleRows)).mode,"single");
  await assert.rejects(db.query("SELECT * FROM erp_signatures_private.versions"),/permission denied/);
 }finally{await db.close();}
});
