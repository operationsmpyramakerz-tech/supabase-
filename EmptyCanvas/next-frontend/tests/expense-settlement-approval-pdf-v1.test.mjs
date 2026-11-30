import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
const require=createRequire(import.meta.url),PDFDocument=require("pdfkit");
const {renderSettlementApprovalPdf}=require("../lib/expense-settlement-approval-pdf.cjs");
test("saved settlement PDF separates evidence references and approval signatures across pages",async()=>{
 const record={expenseId:"receipt-1",memberName:"عبد الله أحمد",date:"2026-11-21",createdAt:"2026-11-21T10:00Z",fundsType:"Online Transfer",settledBy:"محمد علي",recipient:"عبد الله أحمد",cashIn:"0",cashOut:"120.123456",receipt:"AB-123",
  documents:Array.from({length:6},(_,index)=>({index,name:index===0?"إيصال التحويل 80%.png":"Transfer receipt "+(index+1)+".png"}))};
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
   const bytes=await renderSettlementApprovalPdf(record,revision,c);
   assert.match(bytes.toString("ascii",0,8),/^%PDF-/);
   const pages=(bytes.toString("latin1").match(/\/Type\s*\/Page\b/g)||[]).length;
   assert.ok(pages>=2);assert.ok(seen.some(x=>x==="FILE 6 / 6"));
   assert.ok(seen.some(x=>x.includes(revision)));assert.ok(seen.includes("120.123456"));
   if(c){assert.equal(pages,reviewPages+2);assert.equal(seen.filter(x=>x==="Electronic Approval Record").length,2);assert.ok(seen.includes("Saved signature version #6"));}
   else{reviewPages=pages;assert.ok(seen.includes("REVIEW COPY"));assert.ok(!seen.includes("Electronic Approval Record"));}
   if(process.env.SETTLEMENT_APPROVAL_PDF_QA_DIR)fs.writeFileSync(process.env.SETTLEMENT_APPROVAL_PDF_QA_DIR+"/"+name+".pdf",bytes);
  }
 }finally{PDFDocument.prototype.text=original;}
});
