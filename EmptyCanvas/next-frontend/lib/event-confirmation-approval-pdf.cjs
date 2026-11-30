"use strict";
const PDFDocument=require("pdfkit");
const {ensurePdfArabicSupport,enableArabicPdf}=require("./pdfArabicSupport");
const {layoutMaintenanceArabicText,drawMaintenanceArabicText}=require("./maintenancePdfTextLayout");
const {attachPageNumbers}=require("./pdfPageNumbers");
const date=v=>new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(new Date(v))+" (Cairo)";
async function renderEventApprovalPdf(record,revision,certificate){
 const {EVENT_APPROVAL_FIELDS,EVENT_APPROVAL_PROJECT_FIELDS,EVENT_APPROVAL_COMPONENT_FIELDS}=await import("./event-confirmation-approval-policy.mjs");
 await ensurePdfArabicSupport();
 const doc=new PDFDocument({size:"A4",margin:36,bufferPages:true,autoFirstPage:false});
 enableArabicPdf(doc);
 const fonts=doc.__pdfArabicFontNames;
 if(!fonts?.regular)throw new Error("Event approval PDF font unavailable");
 const chunks=[];
 const done=new Promise((resolve,reject)=>{doc.on("data",chunk=>chunks.push(chunk));doc.once("end",()=>resolve(Buffer.concat(chunks)));doc.once("error",reject);});
 attachPageNumbers(doc);
 const dark="#111827",muted="#64748B",orange="#EA580C",border="#E2E8F0",x=36,w=595.28-72;
 let y=0,currentGroup="";
 function layout(value,width,size=11,bold=false){
  return layoutMaintenanceArabicText(doc,String(value??"Not recorded"),width,{fontName:bold?(fonts.bold||fonts.regular):fonts.regular,fontSize:size,lineGap:2});
 }
 function draw(l,left,top,width,color=dark){
  doc.fillColor(color);drawMaintenanceArabicText(doc,l,left,top,width);
 }
 function label(value,left,top,width,size=11,color=dark,bold=false){
  const l=layout(value,width,size,bold);draw(l,left,top,width,color);return l.height;
 }
 function page(section){
  doc.addPage();
  label("PYRAMAKERZ / EVENTS",x,36,w,10,orange,true);
  label(section,x,55,w,20,dark,true);
  doc.roundedRect(x,87,w,27,8).fill(certificate?"#DCFCE7":"#FFF7ED");
  label(certificate?"APPROVED":"REVIEW COPY",x+12,92,w-24,11,certificate?"#166534":orange,true);
  let headerY=123;
  for(const [str,size] of [["Event ID: "+record.eventId,9],["Record revision: "+revision,8]]){
   headerY+=label(str,x,headerY,w,size,muted)+4;
  }
  doc.moveTo(x,headerY+3).lineTo(x+w,headerY+3).strokeColor(border).stroke();
  y=headerY+14;
  const footer=doc.page.height-83;
  label("Approval of the saved event plan only; operational confirmation is separate.",x,footer,w,9,muted);
  label("Resource URLs are references, not verified file contents or cryptographic PDF signatures.",x,footer+14,w,9,muted);
 }
 const bottom=()=>doc.page.height-100;
 function drawGroup(title){
  doc.roundedRect(x,y,w,26,7).fill("#F1F5F9");
  label(title,x+10,y+4,w-20,11,dark,true);y+=34;
 }
 function nextContentPage(){
  page("Saved Event Plan - Continued");
  if(currentGroup)drawGroup(currentGroup+" - Continued");
 }
 function group(title){
  if(y+80>bottom()){currentGroup="";nextContentPage();}
  currentGroup=title;drawGroup(title);
 }
 const dateKeys=new Set(["event_start_date","event_end_date","venue_setup_time","created_at"]);
 function field(key,title,value){
  let v=value==null||value===""?"Not recorded":String(value);
  if(dateKeys.has(key)&&value&&Number.isFinite(Date.parse(value)))v=date(value)+"\nSaved: "+value;
  const left=x+11,valueX=x+154,valueW=w-166;
  const lay=layout(v,valueW,10.5);
  let remaining=lay.lines.slice(),part=0;
  while(remaining.length){
   const labelLayout=layout(title+(part?" (continued)":""),134,9,true);
   if(y+Math.max(lay.lineHeight,labelLayout.height,24)+14>bottom())nextContentPage();
   const count=Math.max(1,Math.min(remaining.length,Math.floor((bottom()-y-14)/lay.lineHeight)));
   const lines=remaining.splice(0,count),h=Math.max(31,labelLayout.height+14,lines.length*lay.lineHeight+14);
   if(y+h>bottom()){remaining.unshift(...lines);nextContentPage();continue;}
   if(part%2===0)doc.roundedRect(x,y,w,h,6).fill("#F8FAFC");
   draw(labelLayout,left,y+7,134,muted);
   draw({...lay,lines,height:lines.length*lay.lineHeight},valueX,y+7,valueW);
   y+=h+3;part++;
  }
 }
 function fields(list,values){for(const [key,labelText] of list)field(key,labelText,values[key]);}
 function rows(title,items,fieldList){
  group(title+" ("+items.length+")");
  if(!items.length){field("none","Saved rows","None");return;}
  for(let i=0;i<items.length;i++){
   group(title+" "+(i+1)+" / "+items.length);
   fields(fieldList,items[i]);
  }
 }
 try{
  page("Saved Event Plan");
  group("Event and contact details");fields(EVENT_APPROVAL_FIELDS.slice(0,12),record.fields);
  group("Venue and logistics");fields(EVENT_APPROVAL_FIELDS.slice(12,21),record.fields);
  group("Budget and record details");fields(EVENT_APPROVAL_FIELDS.slice(21),record.fields);
  rows("Project",record.projects,EVENT_APPROVAL_PROJECT_FIELDS);
  rows("Marketing material",record.marketingMaterials,EVENT_APPROVAL_COMPONENT_FIELDS);
  rows("Venue requirement",record.venueRequirements,EVENT_APPROVAL_COMPONENT_FIELDS);
  if(certificate){
   const signatures=[...certificate.signatures].sort((a,b)=>a.ordinal-b.ordinal);
   const start=()=>{page("Electronic Approval Record");label("Cycle "+certificate.cycle+" / "+certificate.mode+" / "+signatures.length+" signer(s)",x,y,w,12,dark,true);label("Approved: "+date(certificate.closedAt),x,y+23,w,10,muted);y+=52;};
   start();
   for(let i=0;i<signatures.length;i++){
    const s=signatures[i],h=118,inkW=168,infoX=x+inkW+30,infoW=x+w-infoX-12;
    if(y+h>bottom())start();
    doc.roundedRect(x,y,w,h,10).fillAndStroke("#FFFFFF",border);
    doc.roundedRect(x+12,y+12,inkW,h-24,8).fill("#F8FAFC");
    doc.image(Buffer.from(s.png,"base64"),x+18,y+18,{fit:[inkW-12,h-36],align:"center",valign:"center"});
    label("SIGNER "+(i+1)+" / "+signatures.length,infoX,y+10,infoW,9,orange,true);
    let size=13,lay=layout(s.name,infoW,size,true);
    while(size>7&&lay.height>50)lay=layout(s.name,infoW,--size,true);
    if(lay.height>50)throw new Error("Approval signer name too large");
    draw(lay,infoX,y+25,infoW);
    label(date(s.decidedAt),infoX,y+81,infoW,10,muted);
    label("Saved signature version #"+s.version,infoX,y+97,infoW,9,muted);
    y+=h+10;
   }
  }
  doc.end();return await done;
 }catch(error){doc.destroy();throw error;}
}
module.exports={renderEventApprovalPdf};
