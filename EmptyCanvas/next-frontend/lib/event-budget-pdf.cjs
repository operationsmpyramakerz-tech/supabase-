"use strict";
const PDFDocument = require("pdfkit");
const { ensurePdfArabicSupport, enableArabicPdf } = require("./pdfArabicSupport");
const { layoutMaintenanceArabicText, drawMaintenanceArabicText } = require("./maintenancePdfTextLayout");
const { attachPageNumbers } = require("./pdfPageNumbers");

async function renderEventBudgetPdf(event,lines) {
  const { BUDGET_CATEGORIES, budgetAmount, budgetTotals } = await import("./event-budget.mjs");
  await ensurePdfArabicSupport();
  const doc = new PDFDocument({size:"A4",margin:36,bufferPages:true,autoFirstPage:false,
    info:{Title:"Event Budget Report",Author:"Pyramakerz Operations Hub"}});
  enableArabicPdf(doc);
  attachPageNumbers(doc);
  const fonts = doc.__pdfArabicFontNames;
  if (!fonts?.regular) throw new Error("Budget PDF font is unavailable.");
  const chunks = [];
  const done = new Promise((resolve,reject) => {
    doc.on("data",chunk => chunks.push(chunk));
    doc.once("end",() => resolve(Buffer.concat(chunks)));
    doc.once("error",reject);
    doc.once("close",() => reject(new Error("Budget PDF interrupted.")));
  });
  const totals = budgetTotals(lines);
  const x = 36, w = 523, bottom = 775;
  const ink = "#171717", muted = "#475569", lineColor = "#dce0e8", orange = "#db5300";
  const widths = [92,207,75,75,74];
  let y;
  function layout(value,width,size,bold=false) {
    return layoutMaintenanceArabicText(doc,String(value ?? ""),width,{fontName:bold ? (fonts.bold || fonts.regular) : fonts.regular,fontSize:size,lineGap:2});
  }
  function draw(value,left,top,width,size,{bold=false,color=ink}={}) {
    const block = layout(value,width,size,bold);
    doc.fillColor(color);
    drawMaintenanceArabicText(doc,block,left,top,width);
    return block.height;
  }
  function page() {
    doc.addPage();
    doc.roundedRect(x,38,w,5,2).fill(orange);
    draw("PYRAMAKERZ / OPERATIONS HUB",x,54,w,10,{bold:true,color:muted});
    draw("Event Budget Report",x,77,w,24,{bold:true});
    y = 113;
    y += draw([event.eventCode,event.eventName,event.organizationName].filter(Boolean).join(" / ").slice(0,310),x,y,w,12,{bold:true}) + 7;
    const dates = [...new Set([event.eventStartDate,event.eventEndDate].filter(Boolean).map(d => String(d).slice(0,10)))].join(" to ");
    y += draw(`${dates ? dates + "  |  " : ""}Currency: EGP`,x,y,w,10,{color:muted}) + 12;
    doc.roundedRect(x,y,w,25,4).fill(ink);
    let left=x;
    ["Category","Budget item","Planned","Actual","Difference"].forEach((heading,index) => {
      draw(heading,left+6,y+6,widths[index]-12,9,{bold:true,color:"#ffffff"});left+=widths[index];
    });
    y+=25;
  }
  try {
    page();
    for (const [index,item] of lines.entries()) {
      const values = [BUDGET_CATEGORIES[item.category],item.name,budgetAmount(item.planned),
        item.actual === null ? "—" : budgetAmount(item.actual),
        item.actual === null ? "—" : budgetAmount(item.planned - item.actual)];
      const blocks = values.map((value,i) => layout(value,widths[i]-12,10,i===1));
      const height = Math.max(30,...blocks.map(b => b.height + 14));
      if (y+height>bottom) page();
      doc.rect(x,y,w,height).fillAndStroke(index%2 ? "#f5f6f8" : "#ffffff",lineColor);
      let left=x;
      blocks.forEach((block,i) => {
        doc.fillColor(i===4 && item.actual !== null && item.actual > item.planned ? "#a01d1d" : ink);
        drawMaintenanceArabicText(doc,block,left+6,y+7,widths[i]-12);left+=widths[i];
      });
      y+=height;
    }
    if (y+105>bottom) page();
    doc.roundedRect(x,y+13,w,59,5).fill("#fff2e7");
    draw(`Total planned: EGP ${budgetAmount(totals.planned)}`,x+10,y+19,w-20,11,{bold:true});
    draw(`Recorded spend: ${totals.recorded ? "EGP "+budgetAmount(totals.actual) : "Not entered"}`,x+10,y+36,w-20,11,{bold:true});
    draw(`Planned minus recorded: ${totals.recorded ? "EGP "+budgetAmount(totals.planned - totals.actual) : "Not available"}`,x+10,y+53,w-20,11,{bold:true});
    draw(`Actual spend recorded for ${totals.recorded} of ${lines.length} items. Blank amounts are not assumed to be zero.`,x,y+80,w,10,{color:muted});
    doc.end();
    return await done;
  } catch (err) {
    doc.destroy();
    await done.catch(()=>{});
    throw err;
  }
}
module.exports = { renderEventBudgetPdf };
