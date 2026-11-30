"use strict";
const {containsArabic,withNativeArabicPdfText}=require("./pdfArabicSupport");
const {layoutMaintenanceArabicText,drawMaintenanceArabicText}=require("./maintenancePdfTextLayout");

// Dedicated maintenance report appendix. The approval record is independent
// of initial request approval, completion status and paper signatures.
const date = value => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(value)) + " (Cairo)";

function appendMaintenanceReportApprovalPdf(doc, cert) {
  const signatures = [...cert.signatures].sort((a,b) => a.ordinal - b.ordinal);
  let offset = 0;
  while (offset < signatures.length) {
    doc.addPage();
    const m = doc.page.margins;
    const x = m.left, w = doc.page.width - x - m.right;
    const bottom = doc.page.height - m.bottom;
    const dark = "#111827", muted = "#64748B", accent = "#EA580C", green = "#166534";
    const label = (value, px, py, width, size=10, color=dark, bold=false) => {
      withNativeArabicPdfText(doc,()=>doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color)
        .text(value, px, py, {width, lineGap: 2,characterSpacing:0}));
    };
    label("ELECTRONIC APPROVAL RECORD", x, 38, w, 10, accent, true);
    label("Maintenance Report Approval", x, 58, w-105, 19, dark, true);
    doc.roundedRect(x+w-100, 56, 100, 28, 8).fill("#DCFCE7");
    doc.font("Helvetica-Bold").fontSize(11).fillColor(green)
      .text("APPROVED", x+w-100, 65, {width:100, align:"center", lineBreak:false});
    doc.roundedRect(x, 100, w, 96, 10).fillAndStroke("#F8FAFC","#E2E8F0");
    label("ORD-"+cert.orderNumber+"  |  "+"Saved technical report", x+14, 113, w-28, 13, dark, true);
    label("Approval cycle "+cert.cycle+"  |  "+cert.mode+" workflow  |  "+signatures.length+" signer(s)", x+14, 136, w-28, 10, muted);
    label("Approved: "+date(cert.closedAt), x+14, 154, w-28, 10);
    label("Document revision: "+cert.revision, x+14, 173, w-28, 8, muted);
    label("Signatures recorded at approval", x, 214, w, 13, dark, true);
    let y = 238;
    // Full-width rows avoid name truncation on long or Arabic names.
    const cardH = 112, gap = 10;
    const noteY = bottom - 51;
    if (y + cardH > noteY - 12) throw new Error("Approval page does not have enough space.");
    while (offset < signatures.length && y+cardH <= noteY-12) {
      const s = signatures[offset];
      doc.roundedRect(x, y, w, cardH, 10).fillAndStroke("#FFFFFF","#E2E8F0");
      const inkW = Math.min(185, w * 0.34);
      const infoX = x+14+inkW+16, infoW = x+w-14-infoX;
      doc.roundedRect(x+12,y+12,inkW,cardH-24,8).fill("#F8FAFC");
      doc.image(Buffer.from(s.png,"base64"),x+18,y+18,{
        fit:[inkW-12,cardH-36],align:"center",valign:"center",
      });
      label("SIGNER "+(offset+1)+" / "+signatures.length, infoX,y+11,infoW,9,accent,true);
      const name = s.name.replace(/[\r\n\t]+/g," ").trim();
      let fontSize=13;
      if(containsArabic(name)){
        const makeLayout=()=>layoutMaintenanceArabicText(doc,name,infoW,{fontName:"Helvetica-Bold",fontSize,lineGap:1});
        let layout=makeLayout();
        while(fontSize>7&&layout.height>49){fontSize--;layout=makeLayout();}
        if(layout.height>49)throw new Error("Approval signer name exceeds available PDF space.");
        doc.fillColor(dark);
        drawMaintenanceArabicText(doc,layout,infoX,y+27,infoW);
      }else{
        const measure=()=>withNativeArabicPdfText(doc,()=>doc.font("Helvetica-Bold").fontSize(fontSize).heightOfString(name,{width:infoW,lineGap:2}));
        while(fontSize>7&&measure()>49)fontSize--;
        if(measure()>49)throw new Error("Approval signer name exceeds available PDF space.");
        label(name,infoX,y+27,infoW,fontSize,dark,true);
      }
      label(date(s.decidedAt), infoX,y+78,infoW,10,muted);
      label("Saved signature version #"+s.version, infoX,y+93,infoW,9,muted);
      offset++; y+=cardH+gap;
    }
    doc.moveTo(x,noteY-8).lineTo(x+w,noteY-8).strokeColor("#E2E8F0").stroke();
    label("Approval covers saved technical logs only — not parts pricing, order closure or paper signatures.",
      x,noteY,w,9,muted);
    label("Electronic approval record; not a cryptographic PDF signature.", x,noteY+24,w,9,muted);
  }
}
module.exports = {appendMaintenanceReportApprovalPdf};
