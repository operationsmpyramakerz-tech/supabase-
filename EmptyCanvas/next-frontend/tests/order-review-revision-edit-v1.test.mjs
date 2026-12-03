import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import crypto from "node:crypto";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const part=(src,a,b)=>{const i=src.indexOf(a),j=b?src.indexOf(b,i+a.length):src.length;assert.ok(i>=0&&j>i);return src.slice(i,j).replace(/^export /gm,"");};
const err=(message,status)=>Object.assign(new Error(message),{status});
const server=read("lib/shopping-cart-order-service.js");

test("revision token is account-bound, cycle-bound, snapshot-bound and cannot become an ordinary edit",async()=>{
 const ctx={crypto,Buffer,Date,accountMemberId:a=>a.teamMemberId,text:v=>String(v??"").trim(),directError:err,sessionSigningSecret:()=>"test-signing-key",
  cleanIds:v=>[...new Set(v)],readOrderRevisionAccess:async()=>({returned:true,canEdit:true,requestId:"7",revision:"snapshot",orderNumber:"194"})};
 vm.runInNewContext(part(server,"function signingSecret()","function productMaps(")+part(server,"export async function authorizeReturnedOrderRevisionToken","export async function submitReturnedOrderRevisionDirect"),ctx);
 const owner={teamMemberId:"12"},other={teamMemberId:"13"};
 const payload={scope:"edit-order",uid:"12",ids:["2","3"],exp:Date.now()+60_000};
 const token=ctx.signPayload({...payload,revisionRequestId:"7",revisionBaseline:"snapshot"});
 assert.equal((await ctx.authorizeReturnedOrderRevisionToken(owner,token)).access.orderNumber,"194");
 await assert.rejects(ctx.authorizeReturnedOrderRevisionToken(other,token),{status:403});
 await assert.rejects(ctx.authorizeReturnedOrderRevisionToken(owner,ctx.signPayload(payload)),{status:409});
 ctx.readOrderRevisionAccess=async()=>({returned:true,canEdit:true,requestId:"8",revision:"snapshot"});
 await assert.rejects(ctx.authorizeReturnedOrderRevisionToken(owner,token),{status:409});
 ctx.readOrderRevisionAccess=async()=>({returned:true,canEdit:true,requestId:"7",revision:"changed"});
 await assert.rejects(ctx.authorizeReturnedOrderRevisionToken(owner,token),{status:409});
 ctx.readOrderRevisionAccess=async()=>({returned:false,canEdit:false});
 await assert.rejects(ctx.authorizeReturnedOrderRevisionToken(owner,token),{status:409});
 assert.equal(await ctx.authorizeReturnedOrderRevisionToken(owner,ctx.signPayload(payload)),null);
});

test("submission route keeps both ordinary grants and bypasses them only for a verified revision",async()=>{
 let revision=null,grants=new Set(),calls=[],tokenError=false;
 const ctx={getLegacyAccountGate:async()=>({ok:true,account:{teamMemberId:"12"}}),
  orderActionGate:(gate,key)=>!gate.ok?gate:grants.has(key)?gate:{...gate,ok:false,status:403,error:key},
  noStore:(body,opts={})=>({body,status:opts.status||200}),authorizeReturnedOrderRevisionToken:async()=>{if(tokenError)throw err("Invalid token",409);return revision;},
  assertShoppingCartSources:async()=>calls.push("sources"),shoppingSourceAllowed:()=>true,getKit:()=>{},
  submitReturnedOrderRevisionDirect:async()=>{calls.push("revision");return {success:true,revisionResubmitted:true};},
  submitShoppingCartOrderDirect:async()=>{calls.push("ordinary");return {success:true};},
  after:()=>{},console};
 vm.runInNewContext(part(read("app/api/orders/shopping-cart/submit-direct/route.js"),"export async function POST("),ctx);
 const submit=body=>ctx.POST({json:async()=>body});
 assert.equal((await submit({editMode:true,revisionEdit:true,editToken:"fake"})).status,403);
 assert.deepEqual(calls,[]);
 grants.add("orders.shopping.edit_submit");assert.equal((await submit({editMode:true})).status,403);
 grants.add("orders.my.edit");assert.equal((await submit({editMode:true})).status,200);
 assert.deepEqual(calls,["sources","ordinary"]);
 grants.clear();revision={access:{canEdit:true}};calls=[];
 assert.equal((await submit({editMode:true,editToken:"valid"})).status,200);
 assert.deepEqual(calls,["sources","revision"]);
 calls=[];tokenError=true;
 assert.equal((await submit({editMode:true,editToken:"stale"})).status,409);assert.deepEqual(calls,[]);
 assert.equal((await submit({editMode:false,revisionEdit:true})).status,403);
});

test("UI and upload ticket retain per-order access; no global feature-grant mutation",()=>{
 const details=read("app/api/orders/current/details-direct/route.js");
 const current=read("components/orders/CurrentOrdersClient.jsx");
 const cart=read("components/orders/ShoppingCartClient.jsx");
 assert.match(details,/revisionEdit: revision\?\.canEdit === true/);
 assert.match(current,/action === "edit" && group\?\.items\?\.length > 0 && group.items.every\(item => item.revisionEdit === true\)/);
 assert.match(current,/revisionEdit: data\?\.revisionEdit === true/);
 assert.match(cart,/activeEditTransfer\?\.revisionEdit === true/);
 assert.match(cart,/"X-Order-Edit-Token": text\(activeEditTransfer.editToken\)/);
 assert.match(cart,/clearEditTransfer\(editKey\)/);
 assert.doesNotMatch(read("lib/order-revision-access.js"),/replaceMemberFeatureAccess|updateById|insertMany/);
});
