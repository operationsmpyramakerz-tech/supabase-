"use strict";

// Presentation only. The caller supplies the same server-validated historical
// signature images and decision timestamps as the full approval appendix.
// No approval, signature version, or authorization state is changed.
const { containsArabic } = require("./pdfArabicSupport");
const { layoutMaintenanceArabicText, drawMaintenanceArabicText, wrapLogicalLines } = require("./maintenancePdfTextLayout");

const GAP = 8;
// The approved mockup is a 207 × 130 card against a 348-wide table.
// Scale from those same coordinates, rather than rearranging the three fields.
const DESIGN_WIDTH = 207;
const TABLE_WIDTH = 348;
const BOX_WIDTH = 312;
// Quarter of the approved v4 card's area: halve both linear dimensions.
const CARD_LINEAR_SCALE = 0.5;
const MIN_FIT_WIDTH = DESIGN_WIDTH * CARD_LINEAR_SCALE;
const SIGNATURE_SECTION_HEIGHT = 96;
const FOOTER_HEIGHT = 34;
const DARK = "#16181D";
const MUTED = "#777E88";
const BORDER = "#D6D9DD";
const FOOTER_BG = "#F4F5F7";
const ACCENT = "#F97316";
const date = value => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(value));

function measureText(doc, value, width, fontName, fontSize) {
  const source = String(value).replace(/[\r\n\t]+/g, " ").trim();
  if (containsArabic(source)) {
    return layoutMaintenanceArabicText(doc, source, width, {fontName, fontSize, lineGap: CARD_LINEAR_SCALE});
  }
  doc.font(fontName).fontSize(fontSize);
  const lines = wrapLogicalLines(source, width, text => doc.widthOfString(text));
  const lineHeight = doc.currentLineHeight(true) + CARD_LINEAR_SCALE;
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
    const offset = align === "right" ? Math.max(0, width-line.width)
      : align === "center" ? Math.max(0, (width-line.width)/2) : 0;
    doc.text(line.text, x + offset, y + index * layout.lineHeight, {lineBreak:false});
  });
}

// Measure all names BEFORE pagination; long or mixed-language names are never
// truncated. A single signer is aligned to the right edge; multiple signers
// retain their real decision order and each receives the same three fields.
function layoutCompactOrderApprovalPdf(doc, certificate, {maxWidth = BOX_WIDTH} = {}) {
  const contentW = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const signatures = [...certificate.signatures].sort((a,b)=>a.ordinal-b.ordinal);
  // Retain the approved shape and reduce its area by 75%. Multiple signers
  // keep the same order and two-column layout, scaled down in the same way.
  const columns = signatures.length > 1 && contentW >= 2*210+GAP ? 2 : 1;
  const referenceWidth = Math.min(BOX_WIDTH,contentW*DESIGN_WIDTH/TABLE_WIDTH,(contentW-(columns-1)*GAP)/columns);
  const width = Math.min(maxWidth,referenceWidth*CARD_LINEAR_SCALE);
  const scale = width/DESIGN_WIDTH;
  const leftWidth = 81*scale;
  const rightWidth = 87*scale;
  const nameLabel = measureText(doc,"HEAD OF DEPARTMENT",leftWidth,"Helvetica-Bold",6.7*scale);
  const accountsLabel = measureText(doc,"ACCOUNTS APPROVAL",leftWidth,"Helvetica-Bold",6.7*scale);
  const dateLabel = measureText(doc,"DATE",rightWidth,"Helvetica-Bold",6.7*scale);
  const signatureLabel = measureText(doc,"SIGNATURE",width-60*scale,"Helvetica",7*scale);
  const valueTop = Math.max(16*scale,5*scale+Math.max(nameLabel.height,accountsLabel.height,dateLabel.height)+2*scale);
  const signatureHeight = Math.max(SIGNATURE_SECTION_HEIGHT*scale,81*scale+signatureLabel.height+5*scale);
  const cards = signatures.map(signature => {
    // Short names keep the reference's larger bold type. Fit ordinary longer
    // names on one line where possible, then wrap rather than truncate.
    let nameSize = 11;
    let name = measureText(doc,signature.name,leftWidth,"Helvetica-Bold",nameSize*scale);
    while (name.lines.length > 1 && nameSize > 9) {
      nameSize -= 0.5;
      name = measureText(doc,signature.name,leftWidth,"Helvetica-Bold",nameSize*scale);
    }
    const signedAt = measureText(doc,date(signature.decidedAt),rightWidth,"Helvetica-Bold",8.5*scale);
    const footerHeight = Math.max(FOOTER_HEIGHT*scale,valueTop+Math.max(name.height,signedAt.height)+5*scale);
    return {signature,name,signedAt,nameLabel:signature.role === "accounts" ? accountsLabel : nameLabel,footerHeight,height:signatureHeight+footerHeight};
  });
  const rows = [];
  for(let start=0;start<cards.length;start+=columns) {
    const batch=cards.slice(start,start+columns);
    rows.push({cards:batch,height:Math.max(...batch.map(card=>card.height))});
  }
  return {width,scale,leftWidth,rightWidth,nameLabel,dateLabel,signatureLabel,valueTop,signatureHeight,rows,firstRowReserve:rows.length?GAP+rows[0].height:0};
}

function drawCompactOrderApprovalPdf(doc, layout, { bottomY, newPage }) {
  // Preserve the exact design proportions but avoid creating an isolated
  // signature page when a normal single-signature report has a smaller
  // remaining space (notably maintenance reports with fixed footer boxes).
  if (layout.rows.length === 1 && layout.rows[0].cards.length === 1) {
    const row = layout.rows[0];
    const available = bottomY()-doc.y-GAP;
    if (available < row.height && layout.width > MIN_FIT_WIDTH) {
      const maxWidth = Math.floor(layout.width*available/row.height)-2;
      if (maxWidth >= MIN_FIT_WIDTH) {
        const fitted = layoutCompactOrderApprovalPdf(doc,{signatures:[row.cards[0].signature]},{maxWidth});
        if (fitted.firstRowReserve <= bottomY()-doc.y) layout=fitted;
      }
    }
  }
  for (const row of layout.rows) {
    if (doc.y + GAP + row.height > bottomY()) newPage();
    const y = doc.y + GAP;
    if (y + row.height > bottomY()) throw new Error("Approval box exceeds available report space");
    const right = doc.page.width - doc.page.margins.right;
    row.cards.forEach((card,index) => {
      const {width,scale:s,signatureHeight} = layout;
      const x = right - width - index*(width+GAP);
      const footerY = y + signatureHeight;
      const radius = 10*s;
      doc.save();
      // White card, light-grey footer clipped to the same rounded corners.
      doc.roundedRect(x,y,width,card.height,radius).fill("#FFFFFF");
      doc.save();
      doc.roundedRect(x,y,width,card.height,radius).clip();
      doc.rect(x,footerY,width,card.footerHeight).fill(FOOTER_BG);
      doc.restore();
      doc.roundedRect(x,y,width,card.height,radius).lineWidth(0.9*s).strokeColor(BORDER).stroke();

      // The original verified PNG stays untouched. Display it large and
      // centered, without a nested box, just as in the approved mockup.
      doc.roundedRect(x+(width-32*s)/2,y+10*s,32*s,3*s,1.5*s).fill(ACCENT);
      doc.image(Buffer.from(card.signature.png,"base64"),x+20*s,y+20*s,{
        fit:[width-40*s,54*s],align:"center",valign:"center",
      });
      doc.moveTo(x+30*s,y+78*s).lineTo(x+width-30*s,y+78*s)
        .lineWidth(0.8*s).strokeColor("#C9CED4").stroke();
      drawText(doc,layout.signatureLabel,x+30*s,y+81*s,width-60*s,{align:"center",color:"#858B94"});

      // Exactly two footer columns: title and name, then historical date.
      doc.moveTo(x+width/2,footerY+7*s).lineTo(x+width/2,y+card.height-7*s)
        .lineWidth(0.7*s).strokeColor("#DCE0E4").stroke();
      const labelStyle = {align:"left",color:MUTED};
      drawText(doc,card.nameLabel,x+11*s,footerY+5*s,layout.leftWidth,labelStyle);
      drawText(doc,layout.dateLabel,x+113*s,footerY+5*s,layout.rightWidth,labelStyle);
      drawText(doc,card.name,x+11*s,footerY+layout.valueTop,layout.leftWidth,{align:card.name.isArabic?"right":"left"});
      drawText(doc,card.signedAt,x+113*s,footerY+layout.valueTop,layout.rightWidth,{align:"left"});
      doc.restore();
    });
    doc.x=doc.page.margins.left;
    doc.y=y+row.height;
  }
}

module.exports = {layoutCompactOrderApprovalPdf,drawCompactOrderApprovalPdf};
