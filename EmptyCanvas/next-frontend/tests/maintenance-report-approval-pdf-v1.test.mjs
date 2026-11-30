import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {PassThrough} from "node:stream";
import {maintenanceReportPayload} from "../lib/maintenance-report-approval-document.mjs";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
const require=createRequire(import.meta.url);
const {pipeMaintenanceReceiptPDF}=require("../lib/maintenanceReceiptPdf.js");
const PDFDocument=require("pdfkit");
// The existing serializer is a pure function. Strip server dependency imports
// in this fixture only; no database, network, receipt links or production data.
const source=fs.readFileSync(new URL("../lib/order-details-data.js",import.meta.url),"utf8").replace(/^import .*;$/gm,"").replace(/^export /gm,"");
const serialize=new Function(source+";return serializeOperationsOrderDetail;")();
test("real saved log serializer and PDF renderer keep all logs, the original paper fields and a separate electronic appendix",async()=>{
 const document={reportKind:"saved-maintenance-technical-report-v1",orderNumber:"999",sourceOwner:"sample",rows:[
  {id:"1",order_type:"Request Maintenance",order_number:"999",team_member_id:"sample",team_member_name:"Sample School",notion_created_time:"2026-11-20T10:00:00Z",product_name:"Laser Machine",issue_description:"Laser beam is weak",spare_parts_replaced:{
   logs:[{serialNumber:"RI43-2516-2027",resolutionMethod:"On-site",actualIssueDescription:"ضعف في الشعاع",repairAction:"تم اختبار power supply عند 80% وكان التيار 25 mA.\nتم تنظيف المرايا والتأكد من مستوى الشعاع.",checklist:["Test the laser output","Clean mirrors"],needed:[{id:"tube",name:"Laser Tube (40 watt)",qty:1}],loggedAt:"2026-11-21T10:30:00Z",technicianName:"Sample Technician"},
   {serialNumber:"RI43-2516-2027",resolutionMethod:"On-site",repairAction:"تم تغيير أنبوب الليزر وتجربة power 80% بنجاح.",replaced:[{id:"tube",name:"Laser Tube (40 watt)",qty:1}],loggedAt:"2026-11-22T11:30:00Z",technicianName:"Sample Technician"}]}},
  {id:"2",order_type:"Request Maintenance",order_number:"999",team_member_id:"sample",team_member_name:"Sample School",notion_created_time:"2026-11-20T10:00:00Z",product_name:"Motor",issue_description:"Noise",repair_action:"Replaced belt and tested motor",serial_number:"M-22",resolution_method:"On-site"}
 ]};
 const payload=maintenanceReportPayload(document,serialize);
 assert.equal(payload.componentLogs.length,3);
 assert.equal(payload.componentLogs[0].sparePartsNeeded[0].qty,1);
 assert.match(payload.componentLogs[0].repairAction,/80%/);
 const pixel=Buffer.alloc(SIGNATURE_PIXELS);
 for(let x=40;x<400;x++){const y=75+Math.floor(Math.sin(x/15)*20);for(let i=0;i<4;i++)pixel[(y+i)*SIGNATURE_WIDTH+x]=255;}
 const image=encodeSignaturePng(pixel.toString("base64"));
 const revision="ab".repeat(32);
 const cert={orderNumber:"999",actionKey:"orders.maintenance.close",cycle:2,mode:"sequential",closedAt:"2026-11-30T14:00:00Z",revision,signatures:Array.from({length:5},(_,i)=>({name:i%2?"محمد أحمد عبد الله":"Sample Reviewer "+(i+1),version:String(i+1),ordinal:i+1,png:image.png,digest:image.digest,decidedAt:"2026-11-30T13:59:00Z"}))};
 const original=PDFDocument.prototype.text;
 const calls=[];
 PDFDocument.prototype.text=function(value,...args){calls.push(String(value));return original.call(this,value,...args);};
 try{
  const pageCount=buffer=>(buffer.toString("latin1").match(/\/Type\s*\/Page\b/g)||[]).length;
  let reviewPages=0;
  for(const [name,c] of [["review",null],["approved",cert]]) {
   calls.length=0;
   const out=new PassThrough(),chunks=[];out.on("data",q=>chunks.push(q));
   const done=new Promise((resolve,reject)=>{out.on("end",resolve);out.on("error",reject)});
   await Promise.all([pipeMaintenanceReceiptPDF({...payload,reportApprovalRevision:revision,reportApprovalPreview:!c,reportApprovalCertificate:c},out),done]);
   const bytes=Buffer.concat(chunks);
   const pages=pageCount(bytes);
   assert.match(bytes.subarray(0,8).toString(),/^%PDF-/);
   assert.ok(pages>=1);
   assert.ok(calls.some(x=>x.includes("Technician Signature")));
   assert.ok(calls.some(x=>x.includes("Machine Owner Signature")));
   assert.ok(!calls.some(x=>x==="Unit Cost"||x==="Total Cost"));
   if(c){
    assert.equal(pages,reviewPages+2);
    assert.equal(calls.filter(x=>x==="ELECTRONIC APPROVAL RECORD").length,2);
    assert.ok(calls.some(x=>x.includes("Saved signature version #5")));
   }else{
    reviewPages=pages;
    assert.ok(calls.some(x=>x.includes("REVIEW COPY")));
    assert.ok(!calls.some(x=>x==="ELECTRONIC APPROVAL RECORD"));
   }
   if(process.env.MAINTENANCE_APPROVAL_PDF_QA_DIR)fs.writeFileSync(process.env.MAINTENANCE_APPROVAL_PDF_QA_DIR+"/"+name+".pdf",bytes);
  }
 }finally{PDFDocument.prototype.text=original;}
});
