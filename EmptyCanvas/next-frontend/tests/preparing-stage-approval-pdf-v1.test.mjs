import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
const require=createRequire(import.meta.url),PDFDocument=require("pdfkit");
const {renderStageApprovalPdf}=require("../lib/preparing-stage-approval-pdf.cjs");
test("stage closure PDF separates evidence references and approval signatures across pages",async()=>{
 const record={projectId:"11111111-1111-4111-8111-111111111111",projectName:"مشروع المدارس 2026",stage:"testing",stageLabel:"Project Testing",closedBy:"عبد الله أحمد",closedAt:"2026-11-21T10:00Z",
  documents:Array.from({length:14},(_,index)=>({index,name:index===0?"محضر الفحص 80%.pdf":"Testing evidence "+(index+1)+".pdf",mime:"application/pdf",size:2048}))};
 const pixel=Buffer.alloc(SIGNATURE_PIXELS);
 for(let x=40;x<400;x++){const y=75+Math.floor(Math.sin(x/15)*20);for(let i=0;i<4;i++)pixel[(y+i)*SIGNATURE_WIDTH+x]=255;}
 const ink=encodeSignaturePng(pixel.toString("base64")),revision="a".repeat(64);
 const cert={revision,cycle:2,mode:"sequential",closedAt:"2026-11-22T10:30Z",signatures:Array.from({length:6},(_,i)=>({name:i%2?"عبد الله أحمد":"Sample approver "+(i+1),decidedAt:"2026-11-22T10:10Z",version:String(i+1),ordinal:i+1,png:ink.png,digest:ink.digest}))};
 const original=PDFDocument.prototype.text,seen=[];
 PDFDocument.prototype.text=function(text,...args){seen.push(String(text));return original.call(this,text,...args);};
 try{
  let reviewPages;
  for(const [name,c] of [["review",null],["approved",cert]]){
   seen.length=0;
   const bytes=await renderStageApprovalPdf(record,revision,c);
   assert.match(bytes.toString("ascii",0,8),/^%PDF-/);
   const pages=(bytes.toString("latin1").match(/\/Type\s*\/Page\b/g)||[]).length;
   assert.ok(pages>=2);assert.ok(seen.some(x=>x==="FILE 14 / 14"));
   assert.ok(seen.some(x=>x.includes(revision)));
   if(c){assert.equal(pages,reviewPages+2);assert.equal(seen.filter(x=>x==="Electronic Approval Record").length,2);assert.ok(seen.includes("Saved signature version #6"));}
   else{reviewPages=pages;assert.ok(seen.includes("REVIEW COPY"));assert.ok(!seen.includes("Electronic Approval Record"));}
   if(process.env.STAGE_APPROVAL_PDF_QA_DIR)fs.writeFileSync(process.env.STAGE_APPROVAL_PDF_QA_DIR+"/"+name+".pdf",bytes);
  }
 }finally{PDFDocument.prototype.text=original;}
});
