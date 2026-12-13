import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { encodeSignaturePng, SIGNATURE_PIXELS, SIGNATURE_WIDTH } from "../lib/signature-image-policy.mjs";
import { orderApprovalPdfInput } from "../lib/order-approval-pdf-policy.mjs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const stripped = file => read(file).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
const rev="f".repeat(32);
const date="2026-12-13T09:00:00Z";
const order={orderNumber:"191",revision:rev,state:"pending_accounts",items:[{id:"1"}]};
const rows=[{id:"1",order_number:"191",order_type:"Request Products",team_member_id:"owner",sv_approval:"Approved",status:"In progress"}];
const fakeInk=Buffer.alloc(SIGNATURE_PIXELS);
for(let x=35;x<445;x++) for(let t=0;t<4;t++) fakeInk[(68+t+Math.floor(Math.sin(x/17)*20))*SIGNATURE_WIDTH+x]=255;
const {png,digest}=encodeSignaturePng(fakeInk.toString("base64"));
const sample={orderNumber:"191",version:"9",decidedAt:date,png,digest,name:"Fixture Accounts"};

test("The write server rejects unconfirmed approvals; preview is exact, authorized and reads only the session actor's signature",async()=>{
 const calls=[];
 const make=(currentOrder=order)=>new Function("rpc","assertOrderRecordVisible",stripped("lib/order-handoff-server.js")+"\nreturn {decideHandoffOrder,loadAccountsOrderSignaturePreview};")(
  async (name,args)=>{calls.push([name,args]);return name==="erp_order_handoff_exact_v1"?{orders:[currentOrder],canAct:true}:name==="erp_signature_current_v1"?{version:"9",png}:{ok:true};},
  async (actor,scope,{number})=>{assert.equal(actor,"accounts");assert.equal(scope,"orders.accounts");if(String(number)!=="191")throw Object.assign(new Error("Outside scope"),{status:403});}
 );
 const {decideHandoffOrder,loadAccountsOrderSignaturePreview}=make();
 for(const [version,confirmed] of [[null,true],["9",false],["9223372036854775808",true],[9,true]]) {
  await assert.rejects(decideHandoffOrder("accounts","accounts","191",rev,null,version,confirmed),{status:400});
 }
 assert.deepEqual(calls,[]);
 await assert.rejects(loadAccountsOrderSignaturePreview("accounts","192"),{status:403});
 assert.deepEqual(calls,[]);
 assert.deepEqual(await loadAccountsOrderSignaturePreview("accounts","191"),{orderNumber:"191",revision:rev,signature:{version:"9",png}});
 assert.deepEqual(calls.at(-1),["erp_signature_current_v1",{p_member_id:"accounts",p_include_image:true}]);
 await assert.rejects(make({...order,state:"preparing"}).loadAccountsOrderSignaturePreview("accounts","191"),{status:409});
 await decideHandoffOrder("accounts","accounts","191",rev,null,"9",true);
 assert.deepEqual(calls.at(-1),["erp_accounts_order_sign_v1",{p_member:"accounts",p_number:"191",p_revision:rev,p_signature:"9",p_confirmed:true}]);
});

test("Details permission can see the Accounts signature without export; reviewed signatures retain the export gate",async()=>{
 const calls=[];
 const make=(allowExport,{signature=sample,stale=false}={})=>{
  const source=stripped("lib/handoff-approval-signatures-server.js").replace(/^  const details = .*;$/m,"  const details = readers;");
  const snapshot={order:{...order,state:"preparing",accountsAt:date},rows};
  const load=async(actor,n)=>{calls.push(["exact",actor,n]);return snapshot;};
  const fresh=async()=>{calls.push(["fresh"]);if(stale)throw Object.assign(new Error("Changed"),{status:409});};
  return new Function("createHash","rpc","orderApprovalPdfInput","validateOrderApprovalPdfCertificate","handoffGate","featureAllowed","readers",
    source+"\nreturn loadHandoffOrderApprovalCertificate;")(
    createHash,async(name,args)=>{calls.push([name,args]);return name==="erp_accounts_order_signature_read_v1"?signature:{signatures:[{ordinal:1,name:"Review"}]};},
    orderApprovalPdfInput,x=>x,async(scope,action)=>{assert.equal(action,"view_details");return {actor:"view-user",account:{}};},()=>allowExport,
    {loadAccountsOrderSnapshot:load,loadWarehouseOrderSnapshot:load,assertWarehouseOrderFresh:fresh,assertAccountsOrderFresh:fresh}
  );
 };
 for(const scope of ["accounts","warehouse"]){
  calls.length=0;
  const {signatures}=await make(false)({scope,orderNumber:"191"});
  assert.deepEqual(signatures,[{name:sample.name,decidedAt:date,png,role:"accounts",ordinal:31}]);
  assert.deepEqual(calls,[["exact","view-user","191"],["erp_accounts_order_signature_read_v1",{p_member:"view-user",p_scope:scope,p_number:"191"}],["fresh"]]);
  const both=await make(true)({scope,orderNumber:"191"});
  assert.deepEqual(both.signatures.map(x=>x.ordinal),[1,31]);
  assert.deepEqual((await make(false,{signature:{...sample,orderNumber:"192"}})({scope,orderNumber:"191"})).signatures,[]);
  assert.deepEqual((await make(false,{signature:{...sample,digest:"a".repeat(64)}})({scope,orderNumber:"191"})).signatures,[]);
  await assert.rejects(make(true,{stale:true})({scope,orderNumber:"191"}),{status:409});
 }
});
