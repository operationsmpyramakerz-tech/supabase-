const PDFDocument = require("pdfkit");
const path = require("path");
const { attachPageNumbers } = require("./pdfPageNumbers");
const { drawStocktakingHeader } = require("./pdfHeader");
const { containsArabic, enableArabicPdf, ensurePdfArabicSupport } = require("./pdfArabicSupport");
const { wrapLogicalLines, layoutMaintenanceArabicText, drawMaintenanceArabicText } = require("./maintenancePdfTextLayout");

function formatDateTime(date) {
  try {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return String(date || "-");
    return d.toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Africa/Cairo",
    });
  } catch {
    return String(date || "-");
  }
}

function ensureText(value, fallback = "—") {
  const text = String(value || "").trim();
  return text || fallback;
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "EGP 0.00";
  return `EGP ${n.toFixed(2)}`;
}

function safeExternalUrl(value) {
  const raw = String(value || "").trim();
  return /^https?:\/\//i.test(raw) ? raw : "";
}

function uniqueTextList(value) {
  const out = [];
  const seen = new Set();
  const push = (entry) => {
    String(entry || "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .forEach((part) => {
        const key = part.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(part);
      });
  };
  if (Array.isArray(value)) value.forEach(push);
  else push(value);
  return out;
}

function normalizeSpareParts(item = {}) {
  const provided = Array.isArray(item.spareParts) ? item.spareParts : [];
  if (provided.length) {
    const seen = new Set();
    return provided
      .map((part) => {
        const name = ensureText(part?.name || part?.component || part?.label, "Spare part");
        const idCode = ensureText(part?.idCode || part?.displayId, "");
        const unit = Number.isFinite(Number(part?.unit ?? part?.unitPrice)) ? Number(part?.unit ?? part?.unitPrice) : 0;
        const qty = Number.isFinite(Number(part?.qty ?? part?.quantity)) ? Number(part?.qty ?? part?.quantity) : 1;
        const total = Number.isFinite(Number(part?.total)) ? Number(part.total) : unit * qty;
        const link = safeExternalUrl(part?.link || part?.url);
        return { name, idCode, unit, qty, total, link };
      })
      .filter((part) => {
        const key = `${part.idCode}|${part.name}`.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  return uniqueTextList(
    item?.sparePartsReplacedNames?.length
      ? item.sparePartsReplacedNames
      : (item?.sparePartsReplacedName || item?.sparePartsReplaced || []),
  ).map((name) => ({ name, idCode: "", unit: 0, qty: 1, total: 0 }));
}

function buildComponentLogs(params = {}) {
  const templateMode = Boolean(params.template);
  const provided = Array.isArray(params.componentLogs) ? params.componentLogs : [];
  if (provided.length) {
    return provided.map((item) => ({
      idCode: ensureText(item?.idCode, ""),
      component: ensureText(item?.component, "Unknown Component"),
      issueDescription: ensureText(item?.issueDescription || item?.issue, "No Issue"),
      serialNumber: templateMode ? "" : ensureText(item?.serialNumber, "—"),
      actualIssueDescription: templateMode ? "" : ensureText(item?.actualIssueDescription),
      repairAction: templateMode ? "" : ensureText(item?.repairAction),
      resolutionMethod: templateMode ? "" : ensureText(item?.resolutionMethod),
      sparePartsNeeded: templateMode ? [] : normalizeSpareParts({ spareParts: item?.sparePartsNeeded || [] }),
      spareParts: templateMode ? [] : normalizeSpareParts(item),
      maintenanceChecklist: Array.isArray(item?.maintenanceChecklist)
        ? item.maintenanceChecklist.map((value) => String(value || "").trim()).filter(Boolean)
        : [],
      logIndex: Number.isFinite(Number(item?.logIndex)) ? Number(item.logIndex) : 0,
      logLabel: ensureText(item?.logLabel, "Log One"),
      loggedAt: item?.loggedAt || null,
      technicianName: ensureText(item?.technicianName, "—"),
    }));
  }

  const rows = Array.isArray(params.rows) && params.rows.length ? params.rows : [{ component: "Maintenance order" }];
  return rows.map((row) => ({
    idCode: ensureText(row?.idCode, ""),
    component: ensureText(row?.component, "Unknown Component"),
    issueDescription: ensureText(params.issueDescription || row?.issue || row?.reason, "No Issue"),
    serialNumber: templateMode ? "" : ensureText(row?.serialNumber || params.serialNumber, "—"),
    actualIssueDescription: templateMode ? "" : ensureText(params.actualIssueDescription),
    repairAction: templateMode ? "" : ensureText(params.repairAction),
    resolutionMethod: templateMode ? "" : ensureText(params.resolutionMethod),
    sparePartsNeeded: [],
    spareParts: templateMode ? [] : uniqueTextList(params.sparePartsReplacedList || params.sparePartsReplaced || [])
      .map((name) => ({ name, idCode: "", unit: 0, qty: 1, total: 0 })),
    maintenanceChecklist: Array.isArray(params.checklist)
      ? params.checklist.map((value) => String(value || "").trim()).filter(Boolean)
      : [],
    logIndex: 0,
    logLabel: "Log One",
    loggedAt: params.logDate || null,
    technicianName: ensureText(params.technicianName, "—"),
  }));
}

async function pipeMaintenanceReceiptPDF(params = {}, stream) {
  await ensurePdfArabicSupport();
  const templateMode = Boolean(params.template);
  const doc = new PDFDocument({ size: "A4", margin: 36, bufferPages: true });
  enableArabicPdf(doc);
  doc.pipe(stream);
  attachPageNumbers(doc);

  const COLORS = {
    text: "#111827",
    muted: "#6B7280",
    border: "#E5E7EB",
    cardBorder: "#F97316",
    soft: "#F9FAFB",
    soft2: "#F3F4F6",
    softOrange: "#FFF7ED",
    dark: "#111827",
    accent: "#EA580C",
  };

  const logoPath = path.join(process.cwd(), "public", "images", "logo.png");
  // The signature heading is 88pt above the bottom margin. Reserve it AND
  // a visible gap, not just the signature boxes.
  const includeApprovalSignatures = typeof params.includeApprovalSignatures === "boolean" ? params.includeApprovalSignatures : params.includeSignatures !== false;
  const includeFooterSignatures = typeof params.includeFooterSignatures === "boolean" ? params.includeFooterSignatures : params.includeSignatures !== false;
  const SIGNATURE_FOOTER_H = includeFooterSignatures ? 96 : 0;
  let bodyStartY = 0;

  const metrics = () => {
    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const mL = doc.page.margins.left;
    const mR = doc.page.margins.right;
    const mB = doc.page.margins.bottom;
    return {
      pageW,
      pageH,
      mL,
      mR,
      mB,
      contentW: pageW - mL - mR,
      maxY: pageH - mB - SIGNATURE_FOOTER_H,
    };
  };

  const drawHeader = (compact = false) => {
    drawStocktakingHeader(doc, {
      title: "Maintenance Report",
      subtitle: `Order: ${ensureText(params.orderId)}  •  Generated: ${formatDateTime(new Date())}`,
      variant: compact ? "compact" : "default",
      logoPath,
      colors: COLORS,
    });
  };

  const ensureSpace = (height = 24) => {
    if (doc.y + height <= metrics().maxY) return;
    doc.addPage();
    drawHeader(true);
    drawOrderData();
  };

  const drawSectionTitle = (title) => {
    ensureSpace(30);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(13).text(String(title || "").trim(), metrics().mL, doc.y, {
      width: metrics().contentW,
    });
    doc.moveDown(0.35);
  };

  const makeValueLayout = (value, width, fontSize = 8.8, fontName = "Helvetica", lineGap = 1) => {
    const raw = ensureText(value);
    const isArabic = containsArabic(raw);
    doc.font(fontName).fontSize(fontSize);
    if (isArabic) return layoutMaintenanceArabicText(doc, raw, width, { fontName, fontSize, lineGap });
    return { display: raw, isArabic: false, align: "left", height: doc.heightOfString(raw, { width, lineGap, align: "left" }) };
  };

  const drawValueLayout = (layout, x, y, width, { fontName = "Helvetica", fontSize = 8.8, lineGap = 1, color = COLORS.text, align, link } = {}) => {
    const safeLink = safeExternalUrl(link);
    const linkOptions = safeLink ? { link: safeLink, underline: true } : {};
    doc.fillColor(color);
    if (layout.isArabic) {
      return drawMaintenanceArabicText(doc, layout, x, y, width, { align, ...linkOptions });
    }
    return doc.font(fontName).fontSize(fontSize).text(layout.display, x, y, {
      width,
      lineGap,
      align: align || layout.align,
      ...linkOptions,
    });
  };

  const drawMetaCard = (x, y, w, label, value) => {
    const layout = makeValueLayout(value, w - 22, 10.5, "Helvetica-Bold", 1);
    const h = Math.max(52, layout.height + 34);
    doc.save();
    doc.roundedRect(x, y, w, h, 13).fillAndStroke("#FFFFFF", COLORS.border);
    doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8.5).text(label, x + 11, y + 10, { width: w - 22 });
    drawValueLayout(layout, x + 11, y + 27, w - 22, { fontName: "Helvetica-Bold", fontSize: 10.5, lineGap: 1 });
    doc.restore();
    return h;
  };

  const drawOrderData = () => {
    const { mL, contentW } = metrics();
    const gap = 8;
    const colW = (contentW - gap * 2) / 3;
    const y = doc.y;
    const heights = [
      drawMetaCard(mL, y, colW, "Team Member", params.teamMember || params.requestedBy),
      drawMetaCard(mL + (colW + gap), y, colW, "Order ID", params.orderId),
      drawMetaCard(mL + (colW + gap) * 2, y, colW, "Request Date", params.createdAt ? formatDateTime(params.createdAt) : "—"),
    ];
    doc.y = y + Math.max(...heights) + 14;
  };

  const textHeight = (value, width, fontSize = 8.8) => makeValueLayout(value, width, fontSize, "Helvetica", 1).height;

  const measureSmallField = (w, value) => {
    const valueH = textHeight(value, w - 18, 8.8);
    return Math.max(46, 10 + 10 + 4 + valueH + 10);
  };

  const drawSmallField = (x, y, w, label, value) => {
    const layout = makeValueLayout(value, w - 18, 8.8, "Helvetica", 1);
    const h = Math.max(46, 10 + 10 + 4 + layout.height + 10);
    doc.save();
    doc.roundedRect(x, y, w, h, 9).fillAndStroke(COLORS.soft, COLORS.border);
    doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8).text(label, x + 9, y + 9, { width: w - 18 });
    drawValueLayout(layout, x + 9, y + 24, w - 18, { fontName: "Helvetica", fontSize: 8.8, lineGap: 1 });
    doc.restore();
    return h;
  };

  const measureRuledField = (lineCount = 1) => Math.max(52, 34 + Math.max(1, Number(lineCount) || 1) * 18);

  const drawRuledField = (x, y, w, label, lineCount = 1) => {
    const count = Math.max(1, Number(lineCount) || 1);
    const h = measureRuledField(count);
    doc.save();
    doc.roundedRect(x, y, w, h, 9).fillAndStroke(COLORS.soft, COLORS.border);
    doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8).text(label, x + 9, y + 9, { width: w - 18 });
    doc.strokeColor("#9CA3AF").lineWidth(0.7);
    const firstY = y + 34;
    const spacing = 18;
    for (let index = 0; index < count; index += 1) {
      const lineY = firstY + index * spacing;
      doc.moveTo(x + 10, lineY).lineTo(x + w - 10, lineY).stroke();
    }
    doc.restore();
    return h;
  };

  const normalizeSparePartColumns = (value) => {
    const allowed = ["idCode", "component", "qty", "unitCost", "totalCost"];
    const requested = Array.isArray(value) ? value.filter((key) => allowed.includes(String(key || ""))) : [];
    return requested.length ? Array.from(new Set(requested)) : allowed;
  };

  const sparePartColumns = normalizeSparePartColumns(params.sparePartColumns);

  const spareTableLayout = (w) => {
    const labels = { idCode: "ID Code", component: "Component", qty: "Qty", unitCost: "Unit Cost", totalCost: "Total Cost" };
    const preferred = { idCode: 72, component: 150, qty: 44, unitCost: 66, totalCost: 72 };
    const numeric = new Set(["qty", "unitCost", "totalCost"]);
    const numberW = 24;
    const inner = Math.max(100, w - 18 - numberW);
    const selected = sparePartColumns.map((key) => ({ key, label: labels[key], width: preferred[key] || 70, numeric: numeric.has(key) }));
    let totalPreferred = selected.reduce((sum, col) => sum + col.width, 0);
    if (!selected.length) return { numberW, columns: [] };
    if (totalPreferred < inner) {
      const found = selected.findIndex((col) => col.key === "component" || col.key === "idCode");
      const flexIndex = found >= 0 ? found : 0;
      selected[flexIndex].width += inner - totalPreferred;
    } else if (totalPreferred > inner) {
      const scale = inner / totalPreferred;
      selected.forEach((col) => { col.width = Math.max(col.numeric ? 38 : 54, col.width * scale); });
      totalPreferred = selected.reduce((sum, col) => sum + col.width, 0);
      if (totalPreferred > inner) selected[0].width = Math.max(44, selected[0].width - (totalPreferred - inner));
    }
    return { numberW, columns: selected };
  };

  const spareCellText = (part, key) => {
    if (key === "idCode") return String(part?.idCode || "").trim() || "—";
    if (key === "component") return ensureText(part?.name, "Spare part");
    if (key === "qty") return String(Number(part?.qty) || 1);
    if (key === "unitCost") return money(part?.unit);
    if (key === "totalCost") return money(part?.total);
    return "";
  };

  const measureTemplateSparePartsTable = (w, rowCount = 3) => {
    const totalH = sparePartColumns.includes("totalCost") ? 24 : 0;
    return 22 + 22 + Math.max(3, Number(rowCount) || 3) * 27 + totalH;
  };

  const drawTemplateSparePartsTable = (x, y, w, title, rowCount = 3) => {
    const rows = Math.max(3, Number(rowCount) || 3);
    const titleH = 22;
    const headerH = 22;
    const rowH = 27;
    const totalH = sparePartColumns.includes("totalCost") ? 24 : 0;
    const tableH = measureTemplateSparePartsTable(w, rows);
    const layout = spareTableLayout(w);
    doc.save();
    doc.roundedRect(x, y, w, tableH, 10).fillAndStroke("#FFFFFF", COLORS.border);
    doc.rect(x, y, w, titleH).fill(COLORS.softOrange);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(8.8).text(title, x + 9, y + 7, { width: w - 18 });
    const headerY = y + titleH;
    doc.rect(x, headerY, w, headerH).fill(COLORS.soft2);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(8.1);
    doc.text("#", x + 9, headerY + 7, { width: layout.numberW });
    let cursorX = x + 9 + layout.numberW;
    layout.columns.forEach((col) => {
      doc.text(col.label, cursorX, headerY + 7, { width: col.width - 4, align: col.numeric ? "right" : "left" });
      cursorX += col.width;
    });
    doc.strokeColor(COLORS.border).lineWidth(0.8).moveTo(x, headerY + headerH).lineTo(x + w, headerY + headerH).stroke();
    for (let index = 0; index < rows; index += 1) {
      const rowY = headerY + headerH + index * rowH;
      if (index > 0) doc.moveTo(x, rowY).lineTo(x + w, rowY).strokeColor(COLORS.border).stroke();
      doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8.2).text(String(index + 1), x + 9, rowY + 8, { width: layout.numberW });
      cursorX = x + 9 + layout.numberW;
      layout.columns.forEach((col) => {
        doc.strokeColor("#9CA3AF").lineWidth(0.7);
        doc.moveTo(cursorX + 3, rowY + 19).lineTo(cursorX + col.width - 7, rowY + 19).stroke();
        cursorX += col.width;
      });
    }
    if (totalH) {
      const totalY = headerY + headerH + rows * rowH;
      doc.moveTo(x, totalY).lineTo(x + w, totalY).strokeColor(COLORS.border).stroke();
      doc.rect(x, totalY, w, totalH).fill(COLORS.softOrange);
      doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(9).text("Total Cost", x + 9, totalY + 7, { width: w - 100 });
      doc.strokeColor("#9CA3AF").lineWidth(0.7).moveTo(x + w - 86, totalY + 17).lineTo(x + w - 10, totalY + 17).stroke();
    }
    doc.restore();
    return tableH;
  };

  const measureSparePartsTable = (w, parts = []) => {
    const safeParts = Array.isArray(parts) ? parts : [];
    const rows = safeParts.length ? safeParts : [{ name: "", empty: true }];
    const totalH = sparePartColumns.includes("totalCost") ? 24 : 0;
    const layout = spareTableLayout(w);
    let bodyH = 0;
    rows.forEach((part) => {
      if (part.empty) { bodyH += 28; return; }
      let maxH = 10;
      layout.columns.forEach((col) => {
        maxH = Math.max(maxH, textHeight(spareCellText(part, col.key), Math.max(20, col.width - 8), 8.2));
      });
      bodyH += Math.max(25, maxH + 13);
    });
    return 22 + 22 + bodyH + totalH;
  };

  const drawSparePartsTable = (x, y, w, title, parts = [], emptyText = "No spare parts", options = {}) => {
    const safeParts = Array.isArray(parts) ? parts : [];
    const rows = safeParts.length ? safeParts : [{ name: emptyText, empty: true }];
    const titleH = 22;
    const headerH = 22;
    const tableH = measureSparePartsTable(w, parts);
    const totalCost = options.totalCost ?? safeParts.reduce((sum, part) => sum + (Number(part.total) || 0), 0);
    const totalH = sparePartColumns.includes("totalCost") ? 24 : 0;
    const layout = spareTableLayout(w);
    doc.save();
    doc.roundedRect(x, y, w, tableH, 10).fillAndStroke("#FFFFFF", COLORS.border);
    doc.rect(x, y, w, titleH).fill(COLORS.softOrange);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(8.8).text(title, x + 9, y + 7, { width: w - 18 });
    const headerY = y + titleH;
    doc.rect(x, headerY, w, headerH).fill(COLORS.soft2);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(8.1);
    doc.text("#", x + 9, headerY + 7, { width: layout.numberW });
    let cursorX = x + 9 + layout.numberW;
    layout.columns.forEach((col) => {
      doc.text(col.label, cursorX, headerY + 7, { width: col.width - 4, align: col.numeric ? "right" : "left" });
      cursorX += col.width;
    });
    doc.strokeColor(COLORS.border).lineWidth(0.8).moveTo(x, headerY + headerH).lineTo(x + w, headerY + headerH).stroke();
    let rowY = headerY + headerH;
    rows.forEach((part, idx) => {
      if (idx > 0) doc.moveTo(x, rowY).lineTo(x + w, rowY).strokeColor(COLORS.border).stroke();
      if (part.empty) {
        doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8.5).text(emptyText, x + 9, rowY + 8, { width: w - 18, align: "center" });
        rowY += 28;
        return;
      }
      let maxH = 10;
      layout.columns.forEach((col) => {
        maxH = Math.max(maxH, textHeight(spareCellText(part, col.key), Math.max(20, col.width - 8), 8.2));
      });
      const rowH = Math.max(25, maxH + 13);
      doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8.2).text(String((options.rowOffset || 0) + idx + 1), x + 9, rowY + 7, { width: layout.numberW });
      cursorX = x + 9 + layout.numberW;
      layout.columns.forEach((col) => {
        const value = spareCellText(part, col.key);
        const layoutValue = makeValueLayout(value, Math.max(20, col.width - 8), 8.2, col.numeric ? "Helvetica-Bold" : "Helvetica", 1);
        drawValueLayout(layoutValue, cursorX, rowY + 7, Math.max(20, col.width - 8), {
          fontName: col.numeric ? "Helvetica-Bold" : "Helvetica",
          fontSize: 8.2,
          lineGap: 1,
          align: col.numeric ? "right" : undefined,
          color: col.key === "component" && part?.link ? "#2563EB" : COLORS.text,
          link: col.key === "component" ? part?.link : "",
        });
        cursorX += col.width;
      });
      rowY += rowH;
    });
    if (totalH) {
      doc.moveTo(x, rowY).lineTo(x + w, rowY).strokeColor(COLORS.border).stroke();
      doc.rect(x, rowY, w, totalH).fill(COLORS.softOrange);
      doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(9).text(options.totalLabel || "Total Cost", x + 9, rowY + 7, { width: w - 100 });
      doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(9).text(money(totalCost), x + w - 88, rowY + 7, { width: 78, align: "right" });
    }
    doc.restore();
    return tableH;
  };

  const measureChecklistBlock = (w, items = []) => {
    const values = Array.isArray(items) ? items.filter(Boolean) : [];
    if (!values.length) return 0;
    let h = 36;
    values.forEach((value) => { h += Math.max(22, textHeight(value, w - 48, 8.6) + 10); });
    return h + 8;
  };

  const drawChecklistBlock = (x, y, w, items = [], checked = false) => {
    const values = Array.isArray(items) ? items.filter(Boolean) : [];
    if (!values.length) return 0;
    const h = measureChecklistBlock(w, values);
    doc.save();
    doc.roundedRect(x, y, w, h, 10).fillAndStroke("#FFFFFF", COLORS.border);
    doc.rect(x, y, w, 24).fill(COLORS.soft2);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(8.8).text("Maintenance Checklist", x + 9, y + 8, { width: w - 18 });
    let rowY = y + 31;
    values.forEach((value) => {
      const layout = makeValueLayout(value, w - 48, 8.6, "Helvetica", 1);
      const rowH = Math.max(22, layout.height + 10);
      const boxX = x + 11;
      const boxY = rowY + 2;
      doc.strokeColor("#64748B").lineWidth(0.8).rect(boxX, boxY, 10, 10).stroke();
      if (checked) {
        doc.strokeColor(COLORS.accent).lineWidth(1.4).moveTo(boxX + 2, boxY + 5).lineTo(boxX + 4.5, boxY + 8).lineTo(boxX + 9, boxY + 2).stroke();
      }
      drawValueLayout(layout, x + 30, rowY, w - 41, { fontName: "Helvetica", fontSize: 8.6, lineGap: 1 });
      rowY += rowH;
    });
    doc.restore();
    return h;
  };

  const measureChecklistActionField = (w, items = [], template = false) => {
    const values = Array.isArray(items) ? items.filter(Boolean) : [];
    if (values.length) return Math.max(64, measureChecklistBlock(w, values));
    return template ? 76 : 58;
  };

  const drawEmptyChecklistActionField = (x, y, w, template = false) => {
    const h = measureChecklistActionField(w, [], template);
    doc.save();
    doc.roundedRect(x, y, w, h, 9).fillAndStroke(COLORS.soft, COLORS.border);
    doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8).text("Maintenance Checklist", x + 9, y + 9, { width: w - 18 });
    if (template) {
      const firstY = y + 31;
      for (let index = 0; index < 2; index += 1) {
        const rowY = firstY + index * 20;
        doc.strokeColor("#64748B").lineWidth(0.8).rect(x + 10, rowY, 10, 10).stroke();
        doc.strokeColor("#9CA3AF").lineWidth(0.7).moveTo(x + 28, rowY + 9).lineTo(x + w - 10, rowY + 9).stroke();
      }
    } else {
      doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8.4).text("No checklist items recorded", x + 9, y + 31, { width: w - 18, align: "center" });
    }
    doc.restore();
    return h;
  };

  const drawChecklistActionField = (x, y, w, items = [], template = false) => {
    const values = Array.isArray(items) ? items.filter(Boolean) : [];
    if (!values.length) return drawEmptyChecklistActionField(x, y, w, template);
    return drawChecklistBlock(x, y, w, values, !template);
  };

  const machineDetailsMeasure = (item, template = false, totalW = metrics().contentW) => {
    const innerW = totalW - 24;
    const gap = 8;
    const fieldW = (innerW - gap) / 2;
    const componentH = measureSmallField(fieldW, item.component);
    const serialH = template ? measureRuledField(1) : measureSmallField(fieldW, item.serialNumber);
    return 38 + Math.max(componentH, serialH) + 12;
  };

  const maintenanceActionMeasure = (item, template = false, totalW = metrics().contentW) => {
    const innerW = totalW - 24;
    const gap = 8;
    const fieldW = (innerW - gap) / 2;
    const resolutionH = template ? measureRuledField(2) : measureSmallField(fieldW, item.resolutionMethod);
    const checklistH = measureChecklistActionField(fieldW, item.maintenanceChecklist, template);
    const actualH = template ? measureRuledField(3) : measureSmallField(fieldW, item.actualIssueDescription);
    const repairH = template ? measureRuledField(3) : measureSmallField(fieldW, item.repairAction);
    return 38 + Math.max(resolutionH, checklistH) + gap + Math.max(actualH, repairH) + 12;
  };

  const maintenanceDetailsMeasure = (item, template = false, totalW = metrics().contentW) => {
    const gap = 8;
    const machineH = machineDetailsMeasure(item, template, totalW);
    const issueH = measureSmallField(totalW, item.issueDescription);
    const actionH = maintenanceActionMeasure(item, template, totalW);
    return machineH + gap + issueH + gap + actionH;
  };

  const drawMaintenanceDetailsFields = (item, index, y, template = false, options = {}) => {
    const metric = metrics();
    const mL = Number.isFinite(Number(options.x)) ? Number(options.x) : metric.mL;
    const contentW = Number.isFinite(Number(options.w)) ? Number(options.w) : metric.contentW;
    const innerW = contentW - 24;
    const gap = 8;
    const fieldW = (innerW - gap) / 2;

    const machineH = machineDetailsMeasure(item, template, contentW);
    doc.save();
    doc.roundedRect(mL, y, contentW, machineH, 15).fillAndStroke("#FFFFFF", COLORS.cardBorder);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(11.5).text("Machine Details", mL + 12, y + 12, { width: contentW - 24 });
    doc.restore();

    const machineFieldY = y + 38;
    drawSmallField(mL + 12, machineFieldY, fieldW, "Component", item.component);
    if (template) drawRuledField(mL + 12 + fieldW + gap, machineFieldY, fieldW, "Serial Number", 1);
    else drawSmallField(mL + 12 + fieldW + gap, machineFieldY, fieldW, "Serial Number", item.serialNumber);

    const issueY = y + machineH + gap;
    const issueH = drawSmallField(mL, issueY, contentW, "Initial Issue", item.issueDescription);

    const actionY = issueY + issueH + gap;
    const actionH = maintenanceActionMeasure(item, template, contentW);
    doc.save();
    doc.roundedRect(mL, actionY, contentW, actionH, 15).fillAndStroke("#FFFFFF", COLORS.cardBorder);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(11.5).text("Maintenance Action", mL + 12, actionY + 12, { width: contentW - 24 });
    doc.restore();

    const actionTopY = actionY + 38;
    const resolutionH = template
      ? drawRuledField(mL + 12, actionTopY, fieldW, "Resolution Method", 2)
      : drawSmallField(mL + 12, actionTopY, fieldW, "Resolution Method", item.resolutionMethod);
    const checklistH = drawChecklistActionField(mL + 12 + fieldW + gap, actionTopY, fieldW, item.maintenanceChecklist, template);
    const secondRowY = actionTopY + Math.max(resolutionH, checklistH) + gap;
    if (template) {
      drawRuledField(mL + 12, secondRowY, fieldW, "Actual Issue Description", 3);
      drawRuledField(mL + 12 + fieldW + gap, secondRowY, fieldW, "Repair Action", 3);
    } else {
      drawSmallField(mL + 12, secondRowY, fieldW, "Actual Issue Description", item.actualIssueDescription);
      drawSmallField(mL + 12 + fieldW + gap, secondRowY, fieldW, "Repair Action", item.repairAction);
    }

    return maintenanceDetailsMeasure(item, template, contentW);
  };

  const drawContinuationHeader = () => {
    drawOrderData();
  };

  const measureLogMeta = (w, item) => {
    const gap = 8;
    const fieldW = (w - gap) / 2;
    const techH = measureSmallField(fieldW, item?.technicianName || "—");
    const when = item?.loggedAt ? formatDateTime(item.loggedAt) : "—";
    const dateH = measureSmallField(fieldW, when);
    return Math.max(techH, dateH);
  };

  const drawLogMeta = (x, y, w, item) => {
    const gap = 8;
    const fieldW = (w - gap) / 2;
    const when = item?.loggedAt ? formatDateTime(item.loggedAt) : "—";
    const techH = drawSmallField(x, y, fieldW, "Technician Name", item?.technicianName || "—");
    const dateH = drawSmallField(x + fieldW + gap, y, fieldW, "Log Date", when);
    return Math.max(techH, dateH);
  };

  const LOG_PALETTES = [
    { border: "#F59E0B", legendFill: "#FFF7ED", legendBorder: "#FED7AA", legendText: "#C2410C" },
    { border: "#7C3AED", legendFill: "#F5F3FF", legendBorder: "#DDD6FE", legendText: "#6D28D9" },
    { border: "#0F766E", legendFill: "#F0FDFA", legendBorder: "#99F6E4", legendText: "#0F766E" },
    { border: "#2563EB", legendFill: "#EFF6FF", legendBorder: "#BFDBFE", legendText: "#1D4ED8" },
  ];

  const logPalette = (item, fallbackIndex = 0) => {
    const rawIndex = Number.isFinite(Number(item?.logIndex)) ? Number(item.logIndex) : Number(fallbackIndex) || 0;
    const normalizedIndex = Math.max(0, rawIndex);
    return LOG_PALETTES[normalizedIndex % LOG_PALETTES.length];
  };

  const drawLogLegend = (x, y, label, palette = LOG_PALETTES[0]) => {
    const safeLabel = ensureText(label, "Log One");
    doc.font("Helvetica-Bold").fontSize(9.2);
    const labelW = Math.min(112, Math.max(72, doc.widthOfString(safeLabel) + 28));
    doc.save();
    doc.roundedRect(x, y, labelW, 24, 12).fillAndStroke(palette.legendFill, palette.legendBorder);
    doc.fillColor(palette.legendText).font("Helvetica-Bold").fontSize(9.2).text(safeLabel, x, y + 7, { width: labelW, align: "center" });
    doc.restore();
    return labelW;
  };


  const drawMaintenanceTemplateCard = (item, index) => {
    const { mL, contentW } = metrics();
    const innerW = contentW - 24;
    const gap = 8;
    const detailsH = maintenanceDetailsMeasure(item, true);
    const neededH = measureTemplateSparePartsTable(innerW, 3);
    const replacedH = measureTemplateSparePartsTable(innerW, 3);
    const fullH = detailsH + gap + neededH + gap + replacedH + 14;

    if (doc.y + fullH + 10 <= metrics().maxY) {
      const y = doc.y;
      drawMaintenanceDetailsFields(item, index, y, true);
      let fy = y + detailsH + gap;
      drawTemplateSparePartsTable(mL + 12, fy, innerW, "Spare Parts Needed", 3);
      fy += neededH + gap;
      drawTemplateSparePartsTable(mL + 12, fy, innerW, "Spare Parts Replaced", 3);
      fy += replacedH;
      doc.y = fy + 10;
      return;
    }

    ensureSpace(Math.min(detailsH + 10, 180));
    if (doc.y + detailsH + 10 > metrics().maxY) {
      doc.addPage();
      drawHeader(true);
      drawContinuationHeader();
    }
    let y = doc.y;
    drawMaintenanceDetailsFields(item, index, y, true);
    doc.y = y + detailsH + 10;

    const sections = [
      { h: measureTemplateSparePartsTable(contentW, 3), draw: (yy) => drawTemplateSparePartsTable(mL, yy, contentW, "Spare Parts Needed", 3) },
      { h: measureTemplateSparePartsTable(contentW, 3), draw: (yy) => drawTemplateSparePartsTable(mL, yy, contentW, "Spare Parts Replaced", 3) },
    ];
    sections.forEach((section) => {
      if (doc.y + section.h + 10 > metrics().maxY) {
        doc.addPage();
        drawHeader(true);
        drawContinuationHeader();
      }
      section.draw(doc.y);
      doc.y += section.h + 10;
    });
  };

  const startReportPage = () => {
    doc.addPage();
    drawHeader(true);
    drawContinuationHeader();
    bodyStartY = doc.y;
  };

  // A block is measured before it is drawn. Only oversized fields use manual
  // line slicing; normal reports keep their original layouts and fonts.
  const pageFieldBlocks = (w, label, value, maxH) => {
    const h = measureSmallField(w, value);
    if (h <= maxH) return [{ height: h, draw: (x, y) => drawSmallField(x, y, w, label, value) }];

    const layout = makeValueLayout(value, w - 18, 8.8, "Helvetica", 1);
    const raw = ensureText(value);
    const lineHeight = layout.isArabic ? layout.lineHeight : doc.currentLineHeight(true) + 1;
    const lines = layout.isArabic ? layout.lines : wrapLogicalLines(raw, w - 18, line => doc.widthOfString(line));
    const maxLines = Math.max(1, Math.floor((maxH - 36) / lineHeight));
    const blocks = [];
    for (let offset = 0; offset < lines.length; offset += maxLines) {
      const slice = lines.slice(offset, offset + maxLines);
      const valueHeight = slice.length * lineHeight;
      const height = Math.max(46, 34 + valueHeight);
      const title = offset ? `${label} · Continued` : label;
      blocks.push({ height, draw: (x, y) => {
        doc.save();
        doc.roundedRect(x, y, w, height, 9).fillAndStroke(COLORS.soft, COLORS.border);
        doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8).text(title, x + 9, y + 9, { width: w - 18 });
        doc.fillColor(COLORS.text);
        if (layout.isArabic) {
          // Slice already shaped/measured logical lines instead of reordering
          // Arabic text a second time or sending it through PDFKit's wrapper.
          drawValueLayout({ ...layout, lines: slice, height: valueHeight }, x + 9, y + 24, w - 18);
        } else {
          doc.font("Helvetica").fontSize(8.8);
          slice.forEach((line, i) => {
            if (line.text) doc.text(line.text, x + 9, y + 24 + i * lineHeight, { lineBreak: false });
          });
        }
        doc.restore();
      } });
    }
    return blocks;
  };

  const drawMaintenanceCard = (item, index) => {
    const { mL, contentW } = metrics();
    const outerPad = 12;
    const innerX = mL + outerPad;
    const innerW = contentW - outerPad * 2;
    const gap = 8;
    const legendReserve = 28;
    const frameBottom = 14;
    const frameOverhead = legendReserve + frameBottom;
    const palette = logPalette(item, index);
    const metaH = measureLogMeta(innerW, item);
    const detailsH = maintenanceDetailsMeasure(item, false, innerW);
    const coreH = metaH + gap + detailsH;
    const needed = Array.isArray(item.sparePartsNeeded) ? item.sparePartsNeeded : [];
    const replaced = Array.isArray(item.spareParts) ? item.spareParts : [];

    // A later log may start on a fresh page, but never abandon an untouched
    // page containing just the report header. Very tall logs are split below.
    if (frameOverhead + coreH > metrics().maxY - doc.y && doc.y > bodyStartY + 0.1) {
      startReportPage();
    }
    const blockCapacity = metrics().maxY - bodyStartY - frameOverhead;
    const blocks = [];

    const drawFrameShell = (segmentY, segmentH, continued = false) => {
      doc.save();
      doc.roundedRect(mL, segmentY + 10, contentW, segmentH - 10, 16).fillAndStroke("#FFFFFF", palette.border);
      doc.restore();
      drawLogLegend(
        mL + 14,
        segmentY,
        continued ? `${ensureText(item?.logLabel, "Log One")} · Continued` : item?.logLabel,
        palette,
      );
    };

    // Keep the original two-column log intact whenever it fits. Otherwise
    // break at meaningful section/row boundaries, and split only fields that
    // cannot fit even on an empty page.
    if (coreH <= blockCapacity) {
      blocks.push({ height: coreH, draw: (x, y) => {
        const nextY = y + drawLogMeta(x, y, innerW, item) + gap;
        drawMaintenanceDetailsFields(item, index, nextY, false, { x, w: innerW });
      } });
    } else {
      const panelPadding = 12;
      const panelOverhead = 50; // 38pt title + 12pt bottom
      const panelW = innerW - panelPadding * 2;
      const fieldW = (panelW - gap) / 2;
      const smallField = (label, value) => ({
        label, value,
        measure: w => measureSmallField(w, value),
        draw: (x, y, w) => drawSmallField(x, y, w, label, value),
      });
      const checklist = {
        measure: w => measureChecklistActionField(w, item.maintenanceChecklist, false),
        draw: (x, y, w) => drawChecklistActionField(x, y, w, item.maintenanceChecklist, false),
        checklist: true,
      };

      const addPanel = (title, children, height) => {
        blocks.push({ height: panelOverhead + height, draw: (x, y) => {
          doc.save();
          doc.roundedRect(x, y, innerW, panelOverhead + height, 15).fillAndStroke("#FFFFFF", COLORS.cardBorder);
          doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(11.5).text(title, x + 12, y + 12, { width: panelW });
          doc.restore();
          children(x + panelPadding, y + 38);
        } });
      };

      const addField = (field, title) => {
        const maxH = blockCapacity - (title ? panelOverhead : 0);
        const w = title ? panelW : innerW;
        for (const block of pageFieldBlocks(w, field.label, field.value, maxH)) {
          if (title) addPanel(title, block.draw, block.height);
          else blocks.push(block);
        }
      };

      const addChecklist = (title) => {
        const maxH = blockCapacity - panelOverhead;
        const values = item.maintenanceChecklist || [];
        if (!values.length) {
          addPanel(title, (x, y) => drawChecklistActionField(x, y, panelW, [], false), measureChecklistActionField(panelW, [], false));
          return;
        }
        let batch = [];
        const flush = () => {
          if (!batch.length) return;
          const rows = batch;
          addPanel(title, (x, y) => drawChecklistActionField(x, y, panelW, rows, false), measureChecklistActionField(panelW, rows, false));
          batch = [];
        };
        for (const value of values) {
          if (measureChecklistActionField(panelW, [...batch, value], false) > maxH) flush();
          if (measureChecklistActionField(panelW, [value], false) > maxH) {
            addField(smallField("Maintenance Checklist (checked)", value), title);
          } else batch.push(value);
        }
        flush();
      };

      const addPair = (title, left, right) => {
        const height = Math.max(left.measure(fieldW), right.measure(fieldW));
        if (height + panelOverhead <= blockCapacity) {
          addPanel(title, (x, y) => {
            left.draw(x, y, fieldW);
            right.draw(x + fieldW + gap, y, fieldW);
          }, height);
        } else {
          addField(left, title);
          const continuedTitle = title.endsWith(" · Continued") ? title : `${title} · Continued`;
          if (right.checklist) addChecklist(continuedTitle);
          else addField(right, continuedTitle);
        }
      };

      if (metaH <= blockCapacity) {
        blocks.push({ height: metaH, draw: (x, y) => drawLogMeta(x, y, innerW, item) });
      } else {
        addField(smallField("Technician Name", item.technicianName));
        addField(smallField("Log Date", item.loggedAt ? formatDateTime(item.loggedAt) : "—"));
      }
      addPair("Machine Details", smallField("Component", item.component), smallField("Serial Number", item.serialNumber));
      addField(smallField("Initial Issue", item.issueDescription));
      addPair("Maintenance Action", smallField("Resolution Method", item.resolutionMethod), checklist);
      addPair("Maintenance Action · Continued", smallField("Actual Issue Description", item.actualIssueDescription), smallField("Repair Action", item.repairAction));
    }

    // Tables normally remain intact in the same log frame. Large tables are
    // divided by row, with continuous numbering and an overall final total.
    for (const [title, parts] of [["Spare Parts Needed", needed], ["Spare Parts Replaced", replaced]]) {
      if (!parts.length) continue;
      let offset = 0;
      const overallTotal = parts.reduce((sum, part) => sum + (Number(part.total) || 0), 0);
      while (offset < parts.length) {
        let end = offset + 1;
        while (end < parts.length && measureSparePartsTable(innerW, parts.slice(offset, end + 1)) <= blockCapacity) end += 1;
        const batch = parts.slice(offset, end);
        const height = measureSparePartsTable(innerW, batch);
        const rowOffset = offset;
        const tableTitle = offset ? `${title} · Continued` : title;
        if (height <= blockCapacity) {
          blocks.push({ height, draw: (x, y) => drawSparePartsTable(x, y, innerW, tableTitle, batch, "No spare parts", {
            rowOffset,
            ...(end === parts.length ? { totalCost: overallTotal } : { totalLabel: "Subtotal" }),
          }) });
        } else {
          // A single exceptionally tall part name cannot fit a table row on
          // any page. Keep that row's selected fields without clipping them.
          const part = batch[0];
          const fields = sparePartColumns.map(key => `${{ idCode: "ID Code", component: "Component", qty: "Qty", unitCost: "Unit Cost", totalCost: "Total Cost" }[key]}: ${spareCellText(part, key)}`);
          blocks.push(...pageFieldBlocks(innerW, `${tableTitle} · Row ${offset + 1}`, fields.join("\n"), blockCapacity));
          if (end === parts.length && sparePartColumns.includes("totalCost")) {
            blocks.push(...pageFieldBlocks(innerW, "Total Cost", money(overallTotal), blockCapacity));
          }
        }
        offset = end;
      }
    }

    // Greedily pack measured blocks. Every new page receives at least one
    // content block, and continuations always get the report header and legend.
    let offset = 0;
    while (offset < blocks.length) {
      const available = metrics().maxY - doc.y;
      let segmentH = frameOverhead;
      let end = offset;
      while (end < blocks.length) {
        const nextH = segmentH + (end > offset ? gap : 0) + blocks[end].height;
        if (nextH > available) break;
        segmentH = nextH;
        end += 1;
      }
      if (end === offset) {
        if (doc.y <= bodyStartY + 0.1) throw new Error("Maintenance PDF block exceeds page content area");
        startReportPage();
        continue;
      }

      const segmentY = doc.y;
      drawFrameShell(segmentY, segmentH, offset > 0);
      let cursorY = segmentY + legendReserve;
      for (let i = offset; i < end; i += 1) {
        if (i > offset) cursorY += gap;
        blocks[i].draw(innerX, cursorY);
        cursorY += blocks[i].height;
      }
      doc.y = segmentY + segmentH + 10;
      offset = end;
      if (offset < blocks.length) startReportPage();
    }
  };


  const drawFooterSignatureBox = (x, y, w, title) => {
    const h = 62;
    doc.save();
    doc.roundedRect(x, y, w, h, 10).fillAndStroke("#FFFFFF", COLORS.border);
    doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(8.6).text(title, x + 10, y + 8, { width: w - 20 });
    doc.fillColor(COLORS.text).font("Helvetica").fontSize(8.2).text("Name", x + 10, y + 27, { width: 44 });
    doc.strokeColor(COLORS.border).lineWidth(0.9).moveTo(x + 54, y + 35).lineTo(x + w - 10, y + 35).stroke();
    doc.fillColor(COLORS.text).font("Helvetica").fontSize(8.2).text("Signature", x + 10, y + 45, { width: 58 });
    doc.strokeColor(COLORS.border).lineWidth(0.9).moveTo(x + 70, y + 53).lineTo(x + w - 10, y + 53).stroke();
    doc.restore();
    return h;
  };

  const drawSignatureFooters = () => {
    if (typeof doc.bufferedPageRange !== "function" || typeof doc.switchToPage !== "function") return;
    const range = doc.bufferedPageRange();
    const total = Number(range?.count) || 0;
    const start = Number(range?.start) || 0;
    if (!total) return;

    for (let i = start; i < start + total; i += 1) {
      try {
        doc.switchToPage(i);
        const { mL, contentW, pageH, mB } = metrics();
        const y = pageH - mB - 72;
        const gap = 14;
        const w = (contentW - gap) / 2;
        const reportLabel=params.reportApprovalPreview
          ? "REVIEW COPY — NOT ELECTRONICALLY APPROVED"
          : (includeApprovalSignatures && params.reportApprovalCertificate) ? "APPROVED TECHNICAL REPORT — SEE ELECTRONIC RECORD" : "";
        const footerLabel=reportLabel ? reportLabel+" · "+String(params.reportApprovalRevision||"").slice(0,12) : "Signatures";
        doc.fillColor(COLORS.text).font("Helvetica-Bold").fontSize(reportLabel?8.8:10).text(footerLabel, mL, y - 16, { width: contentW });
        drawFooterSignatureBox(mL, y, w, "Technician Signature");
        drawFooterSignatureBox(mL + w + gap, y, w, "Machine Owner Signature");
      } catch {}
    }
  };

  drawHeader(false);
  drawOrderData();
  bodyStartY = doc.y;

  const componentLogs = buildComponentLogs(params);
  componentLogs.forEach((item, index) => {
    if (templateMode) drawMaintenanceTemplateCard(item, index);
    else {
      drawMaintenanceCard(item, index);
    }
  });
  const compactApproval = includeApprovalSignatures && !templateMode && params.approvalCertificate && params.approvalCertificateLayout === "compact";
  if (compactApproval) {
    const {layoutCompactOrderApprovalPdf,drawCompactOrderApprovalPdf} = require("./order-approval-compact-pdf.cjs");
    drawCompactOrderApprovalPdf(doc,layoutCompactOrderApprovalPdf(doc,params.approvalCertificate),{
      bottomY: () => metrics().maxY,
      newPage: startReportPage,
    });
  }
  if (includeFooterSignatures) drawSignatureFooters();
  if (includeApprovalSignatures && !templateMode && params.approvalCertificate && !compactApproval) require("./order-approval-pdf.cjs").appendOrderApprovalPdf(doc, params.approvalCertificate);
  if (includeApprovalSignatures && !templateMode && params.reportApprovalCertificate) require("./maintenance-report-approval-pdf.cjs").appendMaintenanceReportApprovalPdf(doc, params.reportApprovalCertificate);

  return await new Promise((resolve, reject) => {
    const done = () => resolve();
    const fail = (err) => reject(err);
    stream.once("finish", done);
    stream.once("close", done);
    stream.once("error", fail);
    doc.once("error", fail);
    doc.end();
  });
}

module.exports = {
  pipeMaintenanceReceiptPDF,
};
