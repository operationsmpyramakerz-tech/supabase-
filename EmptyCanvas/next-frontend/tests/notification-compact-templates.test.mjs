import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import { notificationEmailAsset, notificationEmailAssetNames } from "../lib/notification-email-assets.js";
import { GET, generateStaticParams } from "../app/email-assets/notification/v1/[asset]/route.js";
const source = readFileSync(new URL("../lib/notification-email.js",import.meta.url),"utf8");
const strip = s=>s.replace(/^import .*;\s*$/gm,"").replace(/^export /gm,"");
function harness(env={}){
 const sent=[];
 const ctx={URL,process:{env},console,smtpConfigured:()=>true,sendNotificationViaSmtp:async email=>{sent.push(email);return {ok:true,provider:"smtp"}},smtpFailureReason:()=>"unavailable",renderOrderRevisionEmail:()=>null};
 vm.runInNewContext(strip(source),ctx);
 return {ctx,sent};
}
const example=(type="Request Products",overrides={})=>({name:"Reviewer",title:"New order awaiting approval",category:"Orders",body:`Actual Owner submitted ORD-222 (${type}). Your approval is required.`,url:"/next/orders-review?q=ORD-222",...overrides});
test("three reviewed approval templates use exact colors, actual order owner and linked order",()=>{
 const {ctx}=harness({ERP_PUBLIC_URL:"https://erp.example.test"});
 for(const [type,theme,color,label,heading] of [
  ["Request Products","request","#15803d","Request Products","New order awaiting approval"],
  ["Withdraw Products","withdraw","#b91c1c","Withdraw Products","New withdrawal awaiting approval"],
  ["Withdrawal Products","withdraw","#b91c1c","Withdraw Products","New withdrawal awaiting approval"],
  ["Request Maintenance","maintenance","#f2b705","Request Maintenance","Maintenance approval required"]
 ]){
  const {html,text,subject}=ctx.renderNotificationEmail(example(type));
  assert.equal(subject,"New order awaiting approval");
  assert.ok(html.includes(`background:${color};border-radius:23px`),type);
  assert.ok(html.includes(`${theme}-icon.png`));assert.ok(html.includes(`${theme}-top.png`));assert.ok(html.includes(`${theme}-bottom.png`));
  assert.match(html,/logo-black\.png/);assert.match(html,/Hello <strong[^>]*>Reviewer<\/strong>, your approval is required/);
  assert.match(html,/ORD-222<\/div><div style="height:1px[^"]*">[^<]*<\/div><div dir="auto"[^>]*>Actual Owner<\/div>/);
  assert.ok(html.includes(`>Order type</div><div`));assert.ok(html.includes(`>${label}</div>`));assert.ok(html.includes(heading));
  assert.match(html,/href="https:\/\/erp\.example\.test\/next\/orders-review\?q=ORD-222"/);
  assert.match(html,/Open Orders Review/);assert.match(html,/text-align:center;">OPERATIONS ERP/);
  assert.match(html,/text-align:center;">Automated ERP notification/);assert.doesNotMatch(html,/Pyramakerz Technologies|<svg|<script|style="[^"]*filter:/);
  assert.ok(text.includes("Actual Owner"));assert.ok(text.includes("https://erp.example.test/next/orders-review?q=ORD-222"));
 }
});
test("canonical fallback restores links and PNGs when ERP_PUBLIC_URL is unset",()=>{
 const {ctx}=harness();const {html}=ctx.renderNotificationEmail(example());
 assert.match(html,/https:\/\/operation\.propyramakerz\.com\/next\/orders-review\?q=ORD-222/);
 assert.match(html,/https:\/\/operation\.propyramakerz\.com\/next\/email-assets\/notification\/v1\/logo-black.png/);
 const {ctx:configured}=harness({ERP_PUBLIC_APP_URL:"https://staging.example.test/next/login"});
 assert.match(configured.renderNotificationEmail(example()).html,/https:\/\/staging\.example\.test\/next\/orders-review/);
});
test("unknown or mismatched notice stays compact generic without fabricated owner, type, or order-specific action",()=>{
 const {ctx}=harness();
 for(const args of [
  example("Unknown order"),example("Request Products",{url:"/next/orders-review?q=ORD-999"}),
  example("Request Products",{url:"/next/orders-review?q=ORD-222&q=ORD-999"}),
  example("Request Products",{category:"Tasks"}),example("Request Products",{title:"Order updated"})
 ]){
  const {html,text}=ctx.renderNotificationEmail(args);
  assert.doesNotMatch(html,/>Order type<|Open Orders Review/);
  assert.ok(text.includes(args.body));
 }
 const regular=ctx.renderNotificationEmail({name:"Reviewer",title:"Task completed",body:"Details here.\nNext line",category:"Tasks",url:"/next/task-management/my-tasks"});
 assert.match(regular.html,/TASKS NOTIFICATION/);assert.match(regular.html,/Details here\.<br>Next line/);
});
test("HTML escape and URL isolation; untrusted URL gets no action button",()=>{
 const {ctx}=harness();
 const attack=example("Request Products",{name:"<script>bad</script>",body:"<img src=x> submitted ORD-222 (Request Products). Your approval is required."});
 const {html}=ctx.renderNotificationEmail(attack);
 assert.match(html,/&lt;img src=x&gt;/);assert.match(html,/&lt;script&gt;bad&lt;\/script&gt;/);
 assert.doesNotMatch(html,/<img src=x|<script>/);
 for(const url of ["https://evil.test/next/orders-review?q=ORD-222","//evil.test/a","javascript:alert(1)","https://bad@operation.propyramakerz.com/next/orders-review?q=ORD-222","http://operation.propyramakerz.com/next/orders-review"]){
  const h=ctx.renderNotificationEmail(example("Request Products",{url})).html;
  assert.doesNotMatch(h,/href=|Open Orders Review/);assert.doesNotMatch(h,/evil\.test|javascript:|bad@/);
 }
});
test("email is passed to existing transport unchanged; plain text contains original notification body",async()=>{
 const {ctx,sent}=harness();
 await ctx.sendNotificationEmail({to:"reviewer@example.test",id:"test",...example("Withdraw Products")});
 assert.equal(sent.length,1);assert.equal(sent[0].to,"reviewer@example.test");assert.match(sent[0].html,/withdraw-icon.png/);
 assert.match(sent[0].text,/Actual Owner submitted ORD-222/);
});
test("asset route exposes only approved immutable PNGs",async()=>{
 assert.equal(notificationEmailAssetNames.length,13);
 assert.deepEqual(generateStaticParams(),notificationEmailAssetNames.map(asset=>({asset})));
 for (const asset of notificationEmailAssetNames) {
  const png=notificationEmailAsset(asset);assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
  const response=await GET(null,{params:Promise.resolve({asset})});
  assert.equal(response.status,200);assert.equal(response.headers.get("content-type"),"image/png");assert.equal(response.headers.get("x-content-type-options"),"nosniff");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
 }
 for (const asset of ["../secret","unknown.png","constructor","__proto__",""]) assert.equal((await GET(null,{params:{asset}})).status,404);
});
test("validated supervision queue produces each reviewed template with the source owner and exact CTA",async()=>{
 const {ctx,sent}=harness();
 const orderTypes=["Request Products","Withdraw Products","Request Maintenance"];
 const events=orderTypes.map((type,i)=>({id:"ordersv:"+i,owner_id:"actual-owner",recipient_id:"reviewer",order_number:String(222+i),
   title:"New order awaiting approval",category:"orders",body:`Actual Owner submitted ORD-${222+i} (${type}). Your approval is required.`,
   url:`/next/orders-review?q=ORD-${222+i}`,in_app_done:true,push_done:true,email_done:false,status:"processing",lease_token:"test",attempts:1}));
 const patches=[];
 Object.assign(ctx,{
   select:async()=>[{id:"reviewer",name:"Reviewer",email:"reviewer@example.test"}],
   supabaseRequest:async(p,o)=>{
    if(p.includes("erp_claim_order_supervision_notifications"))return events;
    if(p.includes("erp_order_supervision_notice_current"))return true;
    if(o.method==="PATCH"){patches.push(o.body);return null;}
    throw Error("Unexpected request "+p);
   },
   canReceiveOrderReviewNotice:async()=>true,getNotificationPreferences:async()=>({settings:{}}),
   allowsChannel:(_s,_t,c)=>c==="email",digestAvailable:async()=>false,eligibleForDigest:()=>false,deliveryReason:s=>s,
   logNotificationDelivery:async()=>{},
 });
 vm.runInNewContext(strip(readFileSync(new URL("../lib/notification-event-worker.js",import.meta.url),"utf8")),ctx);
 const result=await ctx.dispatchQueuedNotifications({supervisionOnly:true,limit:6});
 assert.equal(result.delivered,3);assert.equal(sent.length,3);
 for(let i=0;i<3;i++){
  const m=sent.find(e=>e.text.includes("ORD-"+(222+i)));assert.ok(m);assert.ok(m.html.includes(orderTypes[i]));assert.match(m.html,/>Actual Owner<\/div>/);assert.match(m.html,/Hello <strong[^>]*>Reviewer<\/strong>/);
 }
 assert.equal(patches.filter(x=>x.email_done===true).length,3);
});
