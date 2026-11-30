import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import { execFileSync } from "node:child_process";
import { mkdtempSync,writeFileSync,rmSync,readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS } from "../lib/signature-image-policy.mjs";
import { orderApprovalPdfInput,validateOrderApprovalPdfCertificate } from "../lib/order-approval-pdf-policy.mjs";
const require=createRequire(import.meta.url);
const {pipeMaintenanceReceiptPDF}=require("../lib/maintenanceReceiptPdf.js");
const {pipeDeliveryReceiptPDF}=require("../lib/deliveryReceiptPdf.js");
const alpha=Buffer.alloc(SIGNATURE_PIXELS);
for(let x=45;x<420;x++){const y=80+Math.floor(Math.sin(x/17)*20);for(let i=0;i<4;i++)alpha[(y+i)*SIGNATURE_WIDTH+x]=255;}
const ink=encodeSignaturePng(alpha.toString("base64"));
const row=(id,type="Request Products")=>({id,order_number:158,team_member_id:"owner",order_type:type,status:"In progress",sv_approval:"Approved",product_name:"Motor",quantity_requested:2});
const valid=orderApprovalPdfInput([row(10),row(11)],["10","11"],"pdf");
const certificate=(action=valid.p_action,count=2)=>({
 orderNumber:"158",actionKey:action,cycle:3,mode:count===1?"single":"sequential",closedAt:"2026-11-30T12:00:00Z",revision:"a".repeat(64),
 signatures:Array.from({length:count},(_,i)=>({name:i===1?"أحمد عبد الله - Operations":i===2?"Very long supervisor name ".repeat(6).trim():"Approval Tester "+(i+1),
  decidedAt:"2026-11-30T11:58:00Z",version:String(i+1),ordinal:i+1,...ink}))
});
test("only exact single-order approved source rows can reach certificate RPC",()=>{
 assert.equal(valid.p_rows.length,2);
 assert.equal(valid.p_rows[0].id,10);
 assert.equal(valid.p_rows[0].team_member_id,undefined);
 for (const rows of [[row(10)],[row(10),row(10)],[row(10),{...row(11),team_member_id:"other"}],
  [row(10),{...row(11),order_number:159}],[row(10),{...row(11),sv_approval:"Pending"}],
  [row(10),{...row(11),status:"Archived"}],[row(10),row(11,"Withdraw Products")],
  [row(10),{...row(11),issue_description:"Created from proposal: Test"}]]) {
  assert.equal(orderApprovalPdfInput(rows,["10","11"],"pdf"),null);
 }
 assert.equal(orderApprovalPdfInput([row(10)],["10"],"maintenance-pdf"),null);
 assert.ok(orderApprovalPdfInput([row(10,"Request Maintenance")],["10"],"pdf"));
 assert.equal(orderApprovalPdfInput([row(10)],["10"],"excel"),null);
 assert.ok(orderApprovalPdfInput([row(10,"Request Maintenance")],["10"],"maintenance-pdf"));
});
test("certificate validation rejects mismatched or tampered signature bytes and identities",()=>{
 const cert=certificate();
 assert.deepEqual(validateOrderApprovalPdfCertificate(cert,valid),cert);
 for (const tamper of [c=>c.orderNumber="159",c=>c.actionKey="wrong",c=>c.signatures[0].digest="0".repeat(64),
  c=>c.signatures[0].png=Buffer.alloc(100).toString("base64"),c=>c.signatures[1].ordinal=1,c=>c.signatures[1].version="1",
  c=>c.signatures[0].decidedAt="2026-12-01T00:00:00Z",c=>c.signatures=[]]){
  const changed=structuredClone(cert);tamper(changed);assert.throws(()=>validateOrderApprovalPdfCertificate(changed,valid),/Invalid approval certificate/);
 }
 assert.equal(validateOrderApprovalPdfCertificate(null,valid),null);
});
async function render(renderer,params){
 const chunks=[];
 const stream=new Writable({write(chunk,enc,cb){chunks.push(Buffer.from(chunk));cb();}});
 const done=new Promise((resolve,reject)=>{stream.once("finish",resolve);stream.once("error",reject);});
 await renderer(params,stream);await done;return Buffer.concat(chunks);
}
const delivery={orderId:"ORD-158",teamMember:"Example school",createdAt:"2026-11-30T10:00:00Z",rows:[{component:"Motor",idCode:"A001",qty:2,unit:100,total:200,reason:"طلب 80%"}],grandQty:2,grandTotal:200};
const maintenance={orderId:"ORD-158",teamMember:"Example school",createdAt:"2026-11-30T10:00:00Z",componentLogs:[{component:"Laser Machine",serialNumber:"RI43-2516-2027",issueDescription:"Weak beam",technicianName:"Technician",loggedAt:"2026-11-30T09:00:00Z",actualIssueDescription:"ضعف الشعاع",repairAction:"تم الفحص عند power 80% و 25 mA",resolutionMethod:"On-site",logLabel:"Log One"}]};
test("three real PDF types preserve original pages and append a bounded paginated approval record",async()=>{
 const external=process.env.PDF_APPROVAL_QA_DIR;
 const dir=external||mkdtempSync(join(tmpdir(),"erp-approval-pdf-"));
 try{
  for(const [name,renderer,params,action] of [
   ["products",pipeDeliveryReceiptPDF,delivery,"orders.review.request_products"],
   ["withdraw",pipeDeliveryReceiptPDF,{...delivery,documentTitle:"Withdrawal Receipt",signatureLabels:["Received from","Operations","Store keeper"]},"orders.review.withdraw_products"],
   ["maintenance",pipeMaintenanceReceiptPDF,maintenance,"orders.review.request_maintenance"],
   ["many",pipeDeliveryReceiptPDF,delivery,"orders.review.request_products"],
   ["landscape",pipeDeliveryReceiptPDF,{...delivery,landscape:true},"orders.review.request_products"],
  ]){
   const count=name==="many"?30:name==="landscape"?7:2;
   const legacy=await render(renderer,params);
   const signed=await render(renderer,{...params,approvalCertificate:certificate(action,count)});
   const legacyPath=join(dir,name+"-legacy.pdf"),signedPath=join(dir,name+".pdf");
   writeFileSync(legacyPath,legacy);writeFileSync(signedPath,signed);
   const getPages=path=>Number(execFileSync("pdfinfo",[path],{encoding:"utf8"}).match(/^Pages:\s+(\d+)/m)[1]);
   const before=getPages(legacyPath),after=getPages(signedPath);
   assert.equal(after-before,Math.ceil(count/(name==="landscape"?2:4)));
   const getText=(path,first,last)=>execFileSync("pdftotext",["-f",String(first),"-l",String(last),"-layout",path,"-"],{encoding:"utf8"});
   const original=getText(legacyPath,1,before).replace(/\b\d+\|\d+\b/g,"");
   const signedOriginal=getText(signedPath,1,before).replace(/\b\d+\|\d+\b/g,"");
   assert.equal(signedOriginal,original,name+" original report changed");
   const appendix=getText(signedPath,before+1,after);
   assert.match(appendix,/Order Review Approval/);assert.match(appendix,/APPROVED/);
   assert.match(appendix,/Saved signature version #1/);
   assert.match(appendix,new RegExp("Saved signature version #"+count+"\\b"));
   assert.match(appendix,/not a cryptographic PDF signature/);
   assert.doesNotMatch(appendix,/Technician Signature|Machine Owner Signature|Delivered to|Received from/);
   for(let page=before+1;page<=after;page++)assert.match(getText(signedPath,page,page),/SIGNER/);
  }
  const blank=join(dir,"template.pdf");writeFileSync(blank,await render(pipeMaintenanceReceiptPDF,{...maintenance,template:true,approvalCertificate:certificate("orders.review.request_maintenance")}));
  assert.doesNotMatch(execFileSync("pdftotext",[blank,"-"],{encoding:"utf8"}),/Order Review Approval/);
 }finally{if(!external)rmSync(dir,{recursive:true,force:true});}
});

test("only authenticated export scopes can load saved signature ink, and scope failures cannot reach RPC", async () => {
 const file = readFileSync(new URL("../lib/order-approval-pdf-service.js", import.meta.url), "utf8");
 const source = file.replace(/^import .*;$/gm,"").replace("export async function","async function");
 const calls = [];
 let resolved={scope:"own",visibleIds:["owner"]}, reply=certificate();
 const rpc=async(name,args)=>{calls.push({name,args});if(reply instanceof Error)throw reply;return reply;};
 const service = new Function("rpc","resolveOrderScope","visibleOrderRow","validateOrderApprovalPdfCertificate",
  source+";return loadOrderApprovalPdfCertificate;")(rpc, async()=>resolved,
  (row,policy)=>policy.scope===null || policy.scope==="all" || policy.visibleIds.includes(row.team_member_id), validateOrderApprovalPdfCertificate);
 const run=(scope,actor="owner",input=valid)=>service({input,scope,account:{teamMemberId:actor}});
 assert.equal(await run("public"),null);assert.equal(await run("operations","owner",null),null);
 resolved={scope:"own",visibleIds:["other"]};assert.equal(await run("operations"),null);
 resolved={scope:null,visibleIds:[]};assert.equal(await run("current","other"),null);
 assert.equal(await run("review",""),null);assert.equal(calls.length,0);
 assert.deepEqual(await run("review","reviewer"),reply);
 assert.equal(calls[0].args.p_actor,"reviewer");assert.equal(calls[0].args.p_scope,"review");
 assert.deepEqual(await run("current"),reply);
 assert.deepEqual(await run("operations"),reply);
 assert.deepEqual(await run("maintenance"),reply);
 reply=null;assert.equal(await run("operations"),null);
 reply=new Error("PRIVATE_IMAGE_DATA");await assert.rejects(run("operations"),e=>e.status===503&&!e.message.includes("PRIVATE_IMAGE_DATA"));
 const route=readFileSync(new URL("../app/api/orders/export-direct/route.js",import.meta.url),"utf8");
 assert.ok(route.indexOf("await verifyScopedOrderAccess(")<route.indexOf("await renderOrderExport("));
 assert.match(route,/approvalExportScope: scope/);assert.doesNotMatch(route,/body\?\.approvalCertificate|body\?\.approvalExportScope/);
 const exporter=readFileSync(new URL("../lib/order-export-service.js",import.meta.url),"utf8");
 assert.match(exporter,/!template && \["pdf", "maintenance-pdf"\]\.includes\(cleanKind\)/);
 assert.match(exporter,/ids\.length <= 500 && normalizedCombinedOrders\.length <= 1/);
 assert.match(exporter,/structuredClone\(orderApprovalPdfInput\(rows, ids, cleanKind\)\)/);
});
