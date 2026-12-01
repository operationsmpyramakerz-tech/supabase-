"use strict";

// Presentation only. The caller supplies the same server-validated historical
// signature images and decision timestamps as the full approval appendix.
// No approval, signature version, or authorization state is changed.
const { containsArabic } = require("./pdfArabicSupport");
const { layoutMaintenanceArabicText, drawMaintenanceArabicText, wrapLogicalLines } = require("./maintenancePdfTextLayout");

const GAP = 8;
const PAD = 10;
const INK_HEIGHT = 38;
const INK_PAD = 4;
const LABEL_WIDTH = 90;
const BOX_WIDTH = 224;
const DARK = "#111827";
const MUTED = "#64748B";
const BORDER = "#E2E8F0";
const labels = ["Head of Department:", "Signature:", "Date:"];
const date = value => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(value));

function measureText(doc, value, width, fontName, fontSize) {
  const source = String(value).replace(/[\r\n\t]+/g, " ").trim();
  if (containsArabic(source)) {
    return layoutMaintenanceArabicText(doc, source, width, {fontName, fontSize, lineGap: 1});
  }
  doc.font(fontName).fontSize(fontSize);
  const lines = wrapLogicalLines(source, width, text => doc.widthOfString(text));
  const lineHeight = doc.currentLineHeight(true) + 1;
  return {lines, lineHeight, height: lines.length * lineHeight, fontName, fontSize};
}

function drawText(doc, layout, x, y, width, {align = "right", color = DARK} = {}) {
  doc.fillColor(color);
  if (layout.isArabic) {
    drawMaintenanceArabicText(doc, layout, x, y, width, {align});
    return;
  }
  doc.font(layout.fontName).fontSize(layout.fontSize);
  layout.lines.forEach((line, index) => {
    const offset = align === "right" ? Math.max(0, width-line.width) : 0;
    doc.text(line.text, x + offset, y + index * layout.lineHeight, {lineBreak:false});
  });
}

// Measure all names BEFORE pagination; long or mixed-language names are never
// truncated. A single signer is aligned to the right edge; multiple signers
// retain their real decision order and each receives the same three fields.
function layoutCompactOrderApprovalPdf(doc, certificate) {
  const contentW = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const width = Math.min(BOX_WIDTH, contentW);
  const valueWidth = width - PAD * 2 - LABEL_WIDTH - 5;
  const labelLayouts = labels.map(label => measureText(doc,label,LABEL_WIDTH,"Helvetica-Bold",8));
  const signatures = [...certificate.signatures].sort((a,b)=>a.ordinal-b.ordinal);
  const cards = signatures.map(signature => {
    const name = measureText(doc, signature.name, valueWidth, "Helvetica-Bold", 9.5);
    const signedAt = measureText(doc, date(signature.decidedAt), valueWidth, "Helvetica", 8.5);
    const nameH = Math.max(name.height, labelLayouts[0].height, 14);
    const dateH = Math.max(signedAt.height, labelLayouts[2].height, 12);
    const inkH = Math.max(INK_HEIGHT, labelLayouts[1].height);
    return {signature, name, signedAt, nameH, dateH, inkH, height:PAD*2+nameH+inkH+dateH+10};
  });
  const columns = Math.max(1,Math.min(2,Math.floor((contentW+GAP)/(width+GAP))));
  const rows = [];
  for(let start=0;start<cards.length;start+=columns) {
    const batch=cards.slice(start,start+columns);
    rows.push({cards:batch,height:Math.max(...batch.map(card=>card.height))});
  }
  return {width,valueWidth,labelLayouts,rows,firstRowReserve:rows.length?GAP+rows[0].height:0};
}

function drawCompactOrderApprovalPdf(doc, layout, { bottomY, newPage }) {
  for (const row of layout.rows) {
    if (doc.y + GAP + row.height > bottomY()) newPage();
    const y = doc.y + GAP;
    if (y + row.height > bottomY()) throw new Error("Approval box exceeds available report space");
    const right = doc.page.width - doc.page.margins.right;
    row.cards.forEach((card,index) => {
      const x = right - layout.width - index*(layout.width+GAP);
      const labelX=x+PAD, valueX=x+layout.width-PAD-layout.valueWidth;
      const nameY=y+PAD, inkY=nameY+card.nameH+5, dateY=inkY+card.inkH+5;
      doc.save();
      doc.roundedRect(x,y,layout.width,row.height,9).lineWidth(0.8).fillAndStroke("#F8FAFC",BORDER);
      const labelStyle={align:"left",color:MUTED};
      drawText(doc,layout.labelLayouts[0],labelX,nameY+(card.nameH-layout.labelLayouts[0].height)/2,LABEL_WIDTH,labelStyle);
      drawText(doc,card.name,valueX,nameY,layout.valueWidth);
      drawText(doc,layout.labelLayouts[1],labelX,inkY+(card.inkH-layout.labelLayouts[1].height)/2,LABEL_WIDTH,labelStyle);
      doc.roundedRect(valueX,inkY,layout.valueWidth,card.inkH,5).lineWidth(0.6).fillAndStroke("#FFFFFF",BORDER);
      doc.image(Buffer.from(card.signature.png,"base64"),valueX+INK_PAD,inkY+INK_PAD,{
        fit:[layout.valueWidth-2*INK_PAD,card.inkH-2*INK_PAD],align:"center",valign:"center",
      });
      drawText(doc,layout.labelLayouts[2],labelX,dateY+(card.dateH-layout.labelLayouts[2].height)/2,LABEL_WIDTH,labelStyle);
      drawText(doc,card.signedAt,valueX,dateY,layout.valueWidth);
      doc.restore();
    });
    doc.x=doc.page.margins.left;
    doc.y=y+row.height;
  }
}

module.exports = {layoutCompactOrderApprovalPdf,drawCompactOrderApprovalPdf};
