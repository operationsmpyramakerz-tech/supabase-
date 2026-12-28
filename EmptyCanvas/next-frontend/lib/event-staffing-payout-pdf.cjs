"use strict";
const PDFDocument = require("pdfkit");
const { ensurePdfArabicSupport, enableArabicPdf } = require("./pdfArabicSupport");
const { layoutMaintenanceArabicText, drawMaintenanceArabicText } = require("./maintenancePdfTextLayout");
const { attachPageNumbers } = require("./pdfPageNumbers");
const roles = { instructor:"Instructor", usher:"Usher", organizer:"Organizer" };
const { formatEventClock } = require("./event-time-display.cjs");
const clock = (start,end) => `${formatEventClock(start)} - ${formatEventClock(end)}`;

async function renderEventStaffingPayoutPdf({ eventName, eventCode, day, rows, sample = false }) {
  const { payoutMoney, paymentSheetRows } = await import("./event-staffing-payouts.mjs");
  rows = paymentSheetRows(rows);
  if (!rows.length) throw new Error("No rows are ready for payout.");
  await ensurePdfArabicSupport();
  const doc = new PDFDocument({ size:"A4", margin:32, autoFirstPage:false, bufferPages:true,
    info:{ Title:"Event Team Payment Receipt Sheet", Author:"Pyramakerz Operations Hub" } });
  enableArabicPdf(doc);
  const fonts = doc.__pdfArabicFontNames;
  if (!fonts?.regular) throw new Error("Arabic PDF font unavailable");
  const chunks = [];
  const done = new Promise((resolve,reject) => {
    doc.on("data",chunk => chunks.push(chunk));
    doc.once("end",() => resolve(Buffer.concat(chunks)));
    doc.once("error",reject);
  });
  attachPageNumbers(doc);
  const ink="#172031", muted="#526176", line="#CBD3DF", soft="#F0F3F7";
  const x=32, width=531.28, bottom=774;
  const widths=[28,147,137,70,149.28];
  const headings=["#","Staff member","Role / station / shift","EGP","Signature on receipt"];
  let y=0;
  function layout(text,w,size,bold=false) {
    return layoutMaintenanceArabicText(doc,String(text ?? ""),w,{ fontName:bold ? (fonts.bold || fonts.regular) : fonts.regular,fontSize:size,lineGap:1.8 });
  }
  function draw(text,left,top,w,size,{bold=false,color=ink}={}) {
    const block=layout(text,w,size,bold);
    doc.fillColor(color);
    drawMaintenanceArabicText(doc,block,left,top,w);
    return block.height;
  }
  function page() {
    doc.addPage();
    draw(sample ? "PYRAMAKERZ / DEMO - NOT FOR PAYMENT" : "PYRAMAKERZ / OPERATIONS HUB",x,34,width,9,{bold:true,color:muted});
    draw("Event Team Payment Receipt Sheet",x,51,width,21,{bold:true});
    const eventText=[eventName || "Event",eventCode].filter(Boolean).join(" / ").slice(0,300);
    const height=draw(eventText,x,87,width,12,{bold:true});
    draw(`Shift date: ${day} (Cairo)    Currency: EGP`,x,91+height,width,10,{color:muted});
    const noteHeight=draw("Sign only after receiving the amount shown on your line.",x,110+height,width,10,{color:muted});
    y=123+height+noteHeight;
    doc.roundedRect(x,y,width,26,4).fill(ink);
    let px=x;
    headings.forEach((heading,index) => {
      draw(heading,px+6,y+7,widths[index]-12,9,{bold:true,color:"#FFFFFF"});
      px+=widths[index];
    });
    y+=26;
  }
  try {
    page();
    rows.forEach((row,index) => {
      const name=String(row.name || "Team member").slice(0,200);
      const role = [roles[row.role] || "Team member",String(row.station || "").slice(0,140)].filter(Boolean).join(" / ") + "\n" + clock(row.start,row.end);
      const values=[String(index+1),name,role,payoutMoney(row.amount)];
      const layouts=values.map((value,i)=>layout(value,widths[i]-12, i===1 ? 11 : 9,i===1 || i===3));
      const height=Math.max(43,...layouts.map(l=>l.height+15));
      if (y+height>bottom) page();
      doc.rect(x,y,width,height).fillAndStroke(index%2===0 ? "#FFFFFF" : "#F8FAFC",line);
      let px=x;
      widths.forEach((w,i) => {
        if(i) doc.moveTo(px,y).lineTo(px,y+height).strokeColor(line).stroke();
        if(i<layouts.length) {
          doc.fillColor(ink);
          drawMaintenanceArabicText(doc,layouts[i],px+6,y+7,w-12);
        } else {
          doc.moveTo(px+12,y+height-11).lineTo(px+w-12,y+height-11).strokeColor("#8D9BAE").stroke();
        }
        px+=w;
      });
      y+=height;
    });
    if(y+55>bottom) page();
    doc.roundedRect(x,y+10,width,32,5).fill(soft);
    draw(`Total: EGP ${payoutMoney(rows.reduce((sum,row)=>sum+row.amount,0))}    /    ${rows.length} payment line(s)`,x+8,y+17,width-16,11,{bold:true});
    doc.end();
    return await done;
  } catch (err) {
    doc.end();
    await done.catch(()=>{});
    throw err;
  }
}
module.exports = { renderEventStaffingPayoutPdf };
