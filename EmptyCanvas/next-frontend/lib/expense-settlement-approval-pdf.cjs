"use strict";
const PDFDocument=require("pdfkit");
const {ensurePdfArabicSupport,enableArabicPdf,containsArabic,withNativeArabicPdfText}=require("./pdfArabicSupport");
const {layoutMaintenanceArabicText,drawMaintenanceArabicText}=require("./maintenancePdfTextLayout");
const {attachPageNumbers}=require("./pdfPageNumbers");
const date=v=>new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(v))+" (Cairo)";
async function renderSettlementApprovalPdf(record,revision,certificate){
 await ensurePdfArabicSupport();
 const doc=new PDFDocument({size:"A4",margin:36,bufferPages:true,autoFirstPage:false});
 enableArabicPdf(doc);
 const chunks=[];
 const done=new Promise((resolve,reject)=>{doc.on("data",chunk=>chunks.push(chunk));doc.once("end",()=>resolve(Buffer.concat(chunks)));doc.once("error",reject);});
 attachPageNumbers(doc);
 const dark="#111827",muted="#64748B",orange="#EA580C",border="#E2E8F0";
 const x=36,w=595.28-72;
 let y=0,contentStart=0;
 function layout(value,width,size=11,bold=false){
  const text=String(value).replace(/[\r\n\t]+/g," ").trim(),fontName=(bold?doc.__pdfArabicFontNames?.bold:doc.__pdfArabicFontNames?.regular)||(bold?"Helvetica-Bold":"Helvetica");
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
  label("PYRAMAKERZ  /  EXPENSES",x,36,w,10,orange,true);
  label(section,x,55,w,20,dark,true);
  const badge=certificate?"APPROVED":"REVIEW COPY";
  doc.roundedRect(x,86,w,28,8).fill(certificate?"#DCFCE7":"#FFF7ED");
  label(badge,x+12,94,w-24,11,certificate?"#166534":orange,true);
  let headerY=124;
  for(const [text,size,color,bold] of [["Settlement ID: "+record.expenseId,9,muted,false],["Payment method: "+record.fundsType,11,dark,true],["Record revision: "+revision,8,muted,false]]){
   const line=layout(text,w,size,bold);
   draw(line,x,headerY,w,color);headerY+=height(line)+6;
  }
  doc.moveTo(x,headerY+2).lineTo(x+w,headerY+2).strokeColor(border).stroke();
  const footer=doc.page.height-83;
  label("Approval of the saved settlement only. Original receipt files remain separate.",x,footer,w,9,muted);
  label("No financial transaction or full ledger audit. Not a cryptographic PDF signature.",x,footer+14,w,9,muted);
  y=contentStart=headerY+15;
 }
 const bottom=()=>doc.page.height-100;
 function card(title,body,extra){
  const lay=layout(body,w-24,11,true);
  const h=24+height(lay)+(extra?19:0)+13;
  if(h>bottom()-contentStart)throw new Error("Settlement record field too large");
  if(y+h>bottom())page("Saved Settlement Record · Continued");
  doc.roundedRect(x,y,w,h,10).fillAndStroke("#F8FAFC",border);
  label(title,x+12,y+10,w-24,9,muted,true);
  draw(lay,x+12,y+25,w-24);
  if(extra)label(extra,x+12,y+28+height(lay),w-24,9,muted);
  y+=h+9;
 }
 try{
  page("Saved Settlement Record");
  card("TEAM MEMBER",record.memberName,"Settlement date: "+record.date);
  card("SETTLED BY",record.settledBy,"Recorded: "+date(record.createdAt));
  card("RECIPIENT",record.recipient);
  card("CASH IN (EGP)",record.cashIn);
  card("CASH OUT (EGP)",record.cashOut);
  card("RECEIPT NUMBER",record.receipt||"See original transfer evidence");
  card("SAVED EVIDENCE",record.documents.length+" file(s)","References only. Open and review the original receipts separately.");
  for(const file of record.documents)card("FILE "+(file.index+1)+" / "+record.documents.length,file.name);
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
module.exports={renderSettlementApprovalPdf};
