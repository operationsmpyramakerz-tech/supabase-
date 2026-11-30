"use strict";
const PDFDocument=require("pdfkit");
const {ensurePdfArabicSupport,enableArabicPdf,containsArabic,withNativeArabicPdfText}=require("./pdfArabicSupport");
const {layoutMaintenanceArabicText,drawMaintenanceArabicText}=require("./maintenancePdfTextLayout");
const {attachPageNumbers}=require("./pdfPageNumbers");
const date=v=>new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(v))+" (Cairo)";
async function renderStageApprovalPdf(record,revision,certificate){
 await ensurePdfArabicSupport();
 const doc=new PDFDocument({size:"A4",margin:36,bufferPages:true,autoFirstPage:false});
 enableArabicPdf(doc);
 const chunks=[];
 const done=new Promise((resolve,reject)=>{doc.on("data",chunk=>chunks.push(chunk));doc.once("end",()=>resolve(Buffer.concat(chunks)));doc.once("error",reject);});
 attachPageNumbers(doc);
 const dark="#111827",muted="#64748B",orange="#EA580C",border="#E2E8F0";
 const x=36,w=595.28-72;
 let y=0;
 function layout(value,width,size=11,bold=false){
  const text=String(value).replace(/[\r\n\t]+/g," ").trim(),fontName=bold?"Helvetica-Bold":"Helvetica";
  if(containsArabic(text))return {arabic:layoutMaintenanceArabicText(doc,text,width,{fontName,fontSize:size,lineGap:2})};
  const height=withNativeArabicPdfText(doc,()=>doc.font(fontName).fontSize(size).heightOfString(text,{width,lineGap:2,characterSpacing:0}));
  return {text,fontName,size,height};
 }
 const height=l=>l.arabic?.height??l.height;
 function draw(l,left,top,width,color=dark){
  doc.fillColor(color);
  if(l.arabic)drawMaintenanceArabicText(doc,l.arabic,left,top,width);
  else withNativeArabicPdfText(doc,()=>doc.font(l.fontName).fontSize(l.size).text(l.text,left,top,{width,lineGap:2,characterSpacing:0}));
 }
 function label(text,left,top,width,size=11,color=dark,bold=false){draw(layout(text,width,size,bold),left,top,width,color);}
 function page(section){
  doc.addPage();
  label("PYRAMAKERZ  /  PROJECTS PREPARING",x,36,w,10,orange,true);
  label(section,x,55,w,20,dark,true);
  const badge=certificate?"APPROVED":"REVIEW COPY";
  doc.roundedRect(x,86,w,28,8).fill(certificate?"#DCFCE7":"#FFF7ED");
  label(badge,x+12,94,w-24,11,certificate?"#166534":orange,true);
  label("Project ID: "+record.projectId,x,124,w,9,muted);
  label("Stage: "+record.stageLabel,x,140,w,11,dark,true);
  label("Record revision: "+revision,x,158,w,8,muted);
  doc.moveTo(x,177).lineTo(x+w,177).strokeColor(border).stroke();
  const footer=doc.page.height-83;
  label("Approval of the saved closure record only. Original uploaded evidence remains separate.",x,footer,w,9,muted);
  label("Does not alter stage status or cryptographically sign the original files.",x,footer+14,w,9,muted);
  y=190;
 }
 const bottom=()=>doc.page.height-100;
 function card(title,body,extra){
  const lay=layout(body,w-24,11,true);
  const h=24+height(lay)+(extra?19:0)+13;
  if(h>bottom()-190)throw new Error("Closure record field too large");
  if(y+h>bottom())page("Stage Closure Record · Continued");
  doc.roundedRect(x,y,w,h,10).fillAndStroke("#F8FAFC",border);
  label(title,x+12,y+10,w-24,9,muted,true);
  draw(lay,x+12,y+25,w-24);
  if(extra)label(extra,x+12,y+28+height(lay),w-24,9,muted);
  y+=h+9;
 }
 try{
  page("Stage Closure Record");
  card("PROJECT",record.projectName);
  card("CLOSED BY",record.closedBy,"Closed: "+date(record.closedAt));
  card("SAVED EVIDENCE",record.documents.length+" file(s)","Review each original document separately before confirming.");
  for(const file of record.documents)card("FILE "+(file.index+1)+" / "+record.documents.length,file.name,file.mime+"  |  "+Math.ceil(file.size/1024)+" KB");
  if(certificate){
   const signatures=[...certificate.signatures].sort((a,b)=>a.ordinal-b.ordinal);
   const start=()=>{page("Electronic Approval Record");label("Cycle "+certificate.cycle+"  /  "+certificate.mode+"  /  "+signatures.length+" signer(s)",x,y,w,12,dark,true);label("Approved: "+date(certificate.closedAt),x,y+20,w,10,muted);y+=47;};
   start();
   for(let i=0;i<signatures.length;i++){
    const s=signatures[i],h=118,inkW=168,infoX=x+inkW+30,infoW=x+w-infoX-12;
    if(y+h>bottom())start();
    doc.roundedRect(x,y,w,h,10).fillAndStroke("#FFFFFF",border);
    doc.roundedRect(x+12,y+12,inkW,h-24,8).fill("#F8FAFC");
    doc.image(Buffer.from(s.png,"base64"),x+18,y+18,{fit:[inkW-12,h-36],align:"center",valign:"center"});
    label("SIGNER "+(i+1)+" / "+signatures.length,infoX,y+10,infoW,9,orange,true);
    let size=13,lay=layout(s.name,infoW,size,true);
    while(size>7&&height(lay)>50)lay=layout(s.name,infoW,--size,true);
    if(height(lay)>50)throw new Error("Approval signer name too large");
    draw(lay,infoX,y+25,infoW);
    label(date(s.decidedAt),infoX,y+81,infoW,10,muted);
    label("Saved signature version #"+s.version,infoX,y+97,infoW,9,muted);
    y+=h+10;
   }
  }
  doc.end();
  return await done;
 }catch(error){doc.destroy();throw error;}
}
module.exports={renderStageApprovalPdf};
