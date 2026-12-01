import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import { execFileSync } from "node:child_process";
import { mkdtempSync,writeFileSync,rmSync,readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS } from "../lib/signature-image-policy.mjs";
const require=createRequire(import.meta.url);
const {pipeMaintenanceReceiptPDF}=require("../lib/maintenanceReceiptPdf.js");
const {pipeDeliveryReceiptPDF}=require("../lib/deliveryReceiptPdf.js");
const alpha=Buffer.alloc(SIGNATURE_PIXELS);
for(let x=40;x<440;x++){const y=84+Math.floor(Math.sin(x/28)*18);for(let j=0;j<4;j++)alpha[(y+j)*SIGNATURE_WIDTH+x]=255;}
const ink=encodeSignaturePng(alpha.toString("base64"));
const certificate=(names=["Approval Tester"],action="orders.review.request_products")=>({
 orderNumber:"185",actionKey:action,cycle:1,mode:names.length===1?"single":"sequential",closedAt:"2026-12-01T10:00:00Z",revision:"a".repeat(64),
 signatures:names.map((name,i)=>({name,decidedAt:"2026-12-01T09:41:00Z",version:String(i+1),ordinal:i+1,...ink})),
});
const delivery={orderId:"ORD-185",teamMember:"Example school",createdAt:"2026-12-01T09:00:00Z",
 rows:[{component:"PVC tube",idCode:"A001",qty:28,unit:0,total:0,reason:"For Grade 8 project"},{component:"Storage plastic box",idCode:"A002",qty:14,unit:39,total:546,reason:"For Grade 8 project"}],
 grandQty:42,grandTotal:546,metaLayout:"teamReasonFirst",groupByReason:false,showReasonTagBar:false,signatureLabels:[]};
const maintenance={orderId:"ORD-185",teamMember:"Example school",createdAt:"2026-12-01T09:00:00Z",componentLogs:[{component:"Laser Machine",serialNumber:"RI43-2516-2027",issueDescription:"Weak beam",technicianName:"Technician",loggedAt:"2026-12-01T09:00:00Z",actualIssueDescription:"ضعف الشعاع",repairAction:"تم الفحص عند power 80% و 25 mA",resolutionMethod:"On-site",logLabel:"Log One"}]};
async function write(renderer,params,path){
 const chunks=[];
 const stream=new Writable({write(chunk,enc,cb){chunks.push(Buffer.from(chunk));cb();}});
 const done=new Promise((resolve,reject)=>{stream.once("finish",resolve);stream.once("error",reject);});
 await renderer(params,stream);await done;writeFileSync(path,Buffer.concat(chunks));
}
const getPages=path=>Number(execFileSync("pdfinfo",[path],{encoding:"utf8"}).match(/^Pages:\s+(\d+)/m)[1]);
const pageText=(path,page)=>execFileSync("pdftotext",page?["-f",String(page),"-l",String(page),"-layout",path,"-"]:["-layout",path,"-"],{encoding:"utf8"});

test("the approved signature card occupies one quarter of its previous area",()=>{
 const PDFDocument=require("pdfkit");
 const {layoutCompactOrderApprovalPdf}=require("../lib/order-approval-compact-pdf.cjs");
 const doc=new PDFDocument({size:"A4",margin:36});
 doc.resume();
 try {
  const layout=layoutCompactOrderApprovalPdf(doc,certificate(["Abdullah"]));
  const previousWidth=Math.min(312,(doc.page.width-72)*207/348);
  const previousHeight=previousWidth*130/207;
  assert.ok(Math.abs(layout.width/previousWidth-0.5)<0.001);
  // The reference height is nominal; real font ascenders can enlarge the
  // name's footer by a fraction of a point, without changing the scale.
  assert.ok(Math.abs(layout.rows[0].height/previousHeight-0.5)<0.005);
  assert.ok(Math.abs(layout.width*layout.rows[0].height/(previousWidth*previousHeight)-0.25)<0.003);
 } finally {doc.end();}
});

test("compact Review PDF contains all three fields below the last table, without a standalone approval appendix",async()=>{
 const external=process.env.PDF_COMPACT_QA_DIR;
 const dir=external||mkdtempSync(join(tmpdir(),"erp-compact-pdf-"));
 try {
  const sample=join(dir,"compact-single.pdf");
  await write(pipeDeliveryReceiptPDF,{...delivery,approvalCertificate:certificate(),approvalCertificateLayout:"compact"},sample);
  assert.equal(getPages(sample),1);
  const single=pageText(sample,1);
  assert.match(single,/Storage plastic box/);assert.match(single,/Approval Tester/);assert.match(single,/01 Dec 2026, 11:41/);
  assert.match(single,/HEAD OF DEPARTMENT\s+DATE/);
  assert.match(single,/SIGNATURE/);
  assert.doesNotMatch(single,/رئيس القسم|التوقيع|التاريخ/);
  assert.ok(single.indexOf("Storage plastic box")<single.indexOf("SIGNATURE"));
  assert.ok(single.indexOf("SIGNATURE")<single.indexOf("HEAD OF DEPARTMENT"));
  assert.ok(single.indexOf("HEAD OF DEPARTMENT")<single.indexOf("Approval Tester"));
  assert.doesNotMatch(single,/Order Review Approval|ELECTRONIC APPROVAL RECORD|Saved signature version/);
  const handover=join(dir,"compact-handover.pdf");
  await write(pipeDeliveryReceiptPDF,{...delivery,signatureLabels:["Operations","Delivered to"],approvalCertificate:certificate(),approvalCertificateLayout:"compact"},handover);
  assert.equal(getPages(handover),1);
  const handoverText=pageText(handover,1);
  assert.ok(handoverText.indexOf("Storage plastic box")<handoverText.indexOf("HEAD OF DEPARTMENT"));
  assert.ok(handoverText.indexOf("HEAD OF DEPARTMENT")<handoverText.indexOf("Handover confirmation"));
  assert.match(handoverText,/Operations/);assert.match(handoverText,/Delivered to/);
  const total=join(dir,"compact-total.pdf");
  await write(pipeDeliveryReceiptPDF,{...delivery,showGrandTotal:true,approvalCertificate:certificate(),approvalCertificateLayout:"compact"},total);
  assert.equal(getPages(total),1);
  assert.ok(pageText(total,1).indexOf("Grand Total")<pageText(total,1).indexOf("Approval Tester"));
  for(const mode of ["","product-tag","kit-tag"]){
   const name=mode||"none";
   const path=join(dir,"compact-long-"+name+".pdf");
   const rows=Array.from({length:45},(_,i)=>({...delivery.rows[0],component:"Component "+String(i+1).padStart(3,"0"),idCode:"ID"+i,productTag:"Group A",kitTag:"Kit A"}));
   await write(pipeDeliveryReceiptPDF,{...delivery,rows,groupMode:mode,showGrandTotal:true,approvalCertificate:certificate(),approvalCertificateLayout:"compact"},path);
   const final=pageText(path,getPages(path));
   assert.match(final,/Component 045/);assert.match(final,/Approval Tester/);assert.match(final,/Grand Total/);
   assert.doesNotMatch(pageText(path),/Order Review Approval/);
  }
  const multiple=join(dir,"compact-multiple.pdf");
  const names=["Approval Tester","أحمد عبد الله","Very long supervisor name ".repeat(10).trim(),"Signer Four","Signer Five","Signer Six","Signer Seven"];
  await write(pipeDeliveryReceiptPDF,{...delivery,approvalCertificate:certificate(names),approvalCertificateLayout:"compact"},multiple);
  const all=pageText(multiple);
  for(const name of ["Approval Tester","Signer Four","Signer Five","Signer Six","Signer Seven"])assert.ok(all.includes(name),name);
  assert.equal((all.match(/HEAD OF DEPARTMENT/g)||[]).length,7);
  assert.equal((all.match(/SIGNATURE/g)||[]).length,7);
  assert.equal((all.match(/01 Dec 2026, 11:41/g)||[]).length,7);
  assert.doesNotMatch(all,/ELECTRONIC APPROVAL RECORD/);
  const withdraw=join(dir,"compact-withdraw.pdf");
  await write(pipeDeliveryReceiptPDF,{...delivery,documentTitle:"Withdrawal Receipt",approvalCertificate:certificate(["Approval Tester"],"orders.review.withdraw_products"),approvalCertificateLayout:"compact"},withdraw);
  assert.equal(getPages(withdraw),1);
  const maintenancePath=join(dir,"compact-maintenance.pdf");
  await write(pipeMaintenanceReceiptPDF,{...maintenance,approvalCertificate:certificate(["Approval Tester"],"orders.review.request_maintenance"),approvalCertificateLayout:"compact"},maintenancePath);
  assert.equal(getPages(maintenancePath),1);
  const maint=pageText(maintenancePath);
  assert.match(maint,/Approval Tester/);assert.match(maint,/HEAD OF DEPARTMENT/);assert.match(maint,/Technician Signature/);assert.doesNotMatch(maint,/Order Review Approval/);
  const blank=join(dir,"compact-template.pdf");
  await write(pipeMaintenanceReceiptPDF,{...maintenance,template:true,approvalCertificate:certificate(["Approval Tester"],"orders.review.request_maintenance"),approvalCertificateLayout:"compact"},blank);
  assert.doesNotMatch(pageText(blank),/Approval Tester/);
  const unchanged=join(dir,"unchanged-appendix.pdf");
  await write(pipeDeliveryReceiptPDF,{...delivery,approvalCertificate:certificate()},unchanged);
  assert.equal(getPages(unchanged),2);assert.match(pageText(unchanged,2),/Order Review Approval/);
 }finally{if(!external)rmSync(dir,{recursive:true,force:true});}
});

test("compact presentation comes from the authenticated review scope only",()=>{
 const service=readFileSync(new URL("../lib/order-export-service.js",import.meta.url),"utf8");
 assert.match(service,/const approvalCertificateLayout = approvalExportScope === "review" \? "compact" : "appendix"/);
 const route=readFileSync(new URL("../app/api/orders/export-direct/route.js",import.meta.url),"utf8");
 assert.match(route,/approvalExportScope: scope/);
 assert.doesNotMatch(route,/body\?\.approvalCertificateLayout/);
});
