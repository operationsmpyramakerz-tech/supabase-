import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {encodeSignaturePng,SIGNATURE_WIDTH,SIGNATURE_PIXELS} from "../lib/signature-image-policy.mjs";
import {EVENT_APPROVAL_FIELDS} from "../lib/event-confirmation-approval-policy.mjs";
const require=createRequire(import.meta.url),PDFDocument=require("pdfkit");
const {renderEventApprovalPdf}=require("../lib/event-confirmation-approval-pdf.cjs");
test("saved event plan PDF covers all sections, long mixed text, exact amounts and signer pages",async()=>{
 const fields={...Object.fromEntries(EVENT_APPROVAL_FIELDS.map(([k])=>[k,null])),event_name:"يوم الروبوت Robotics",event_code:"EVT-123",event_type:"tech_day",event_start_date:"2026-12-15T09:00Z",created_at:"2026-11-22T10:00Z",venue_name:"Alexandria",contact_person:"Sample contact",expected_attendees:"150",working_cost:"120.123456",transport_cost:"50.25",total_cost:"170.373456",operations_notes:("نسبة الطاقة 80% ودرجة حرارة المحرك 25 mA. Confirm setup.\n").repeat(50),location_url:"https://example.test/location"};
 const row={name:"Laser",quantity:"2",operatingCost:"1.5",rentalCost:"0",unitCost:"1.5",totalCost:"3",linkUrl:"https://example.test/catalog",photoUrl:"https://example.test/photo.png"};
 const record={eventId:"11111111-1111-4111-8111-111111111111",fields,projects:[{title:"Robotics project",quantity:"1",workingCost:"120.123456"}],marketingMaterials:[row],venueRequirements:[{...row,name:"Power supply"}]};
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
   const bytes=await renderEventApprovalPdf(record,revision,c);
   assert.match(bytes.toString("ascii",0,8),/^%PDF-/);
   const pages=(bytes.toString("latin1").match(/\/Type\s*\/Page\b/g)||[]).length;
   assert.ok(pages>=5);assert.ok(seen.some(x=>x.includes(revision)));assert.ok(seen.includes("120.123456"));assert.ok(seen.includes("170.373456"));assert.ok(seen.includes("Power supply"));assert.ok(seen.includes("https://example.test/catalog"));assert.ok(seen.some(x=>x.includes("80%")));
   if(c){assert.equal(pages,reviewPages+2);assert.equal(seen.filter(x=>x==="Electronic Approval Record").length,2);assert.ok(seen.includes("Saved signature version #6"));}
   else{reviewPages=pages;assert.ok(seen.includes("REVIEW COPY"));assert.ok(!seen.includes("Electronic Approval Record"));}
   if(process.env.EVENT_APPROVAL_PDF_QA_DIR)fs.writeFileSync(process.env.EVENT_APPROVAL_PDF_QA_DIR+"/"+name+".pdf",bytes);
  }
 }finally{PDFDocument.prototype.text=original;}
});
