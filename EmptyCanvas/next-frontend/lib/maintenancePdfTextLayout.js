const { containsArabic, withNativeArabicPdfText } = require("./pdfArabicSupport");
const { baseDirection, prepareMixedArabicReason, isMixedArabicReason } = require("./pdfMixedArabicReason");

const { getEmbeddingLevels, getReorderedIndices, getMirroredCharacter } = require("./maintenanceBidi");

const graphemeSegmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

// PDFKit/fontkit shapes the letters in each Arabic word, but PDFKit does not
// perform paragraph-level BiDi layout. Keep the existing native word-order
// convention, including intact English phrases/codes/numbers. Never pass its
// result back into PDFKit's automatic line wrapper: that can move the FIRST
// logical word (last visual word) to the NEXT line, as in ORD-155.
function visualLine(logical, direction) {
  if (!containsArabic(logical)) return logical;
  // Retain the source paragraph direction on every continuation line.
  if (isMixedArabicReason(logical)) return prepareMixedArabicReason(logical, { direction }).text;
  const words = logical.match(/\S+/gu) || [];
  const runs = [];
  for (const word of words) {
    const numeric = /^[\p{N}.,:/+%\-–]+$/u.test(word);
    const previous = runs[runs.length - 1];
    if (numeric && previous?.numeric) previous.words.push(word);
    else runs.push({ numeric, words: [word] });
  }
  // Pure Arabic remains RTL even inside a paragraph that starts in English.
  return runs.reverse().map(run => run.words.join(" ")).join(" ");
}

// Preserve LTR technical values inside RTL paragraphs, including Arabic percent
// and decimal signs, dates, serials, measurement units and glued Latin words.
// Isolates exist only during layout, not in the PDF or stored order text.
const TECH_TOKEN = String.raw`(?:[+\-\u2212](?=\p{Nd}))?[\p{Script=Latin}\p{Nd}](?:[\p{Script=Latin}\p{Nd}\p{M}]|[.,\u066B\u066C:/+_\-\u2212\u2013@#&=](?=[\p{Script=Latin}\p{Nd}])|[%\u066A°])*`;
const TECH_RUN = new RegExp(`${TECH_TOKEN}(?:[^\\S\\r\\n]+(?:[%\\u066A]|${TECH_TOKEN}))*`, "gu");
const PLAIN_ARABIC = /^[\p{L}\p{M}\s\u200C\u200D]+$/u;
const ARABIC_LETTER = /\p{Script=Arabic}/u;

function buildMeasuredLine(logical, direction, measure) {
  // Retain the existing single-call path for unambiguous Arabic-only words
  // and for ordinary Latin continuation lines.
  if (!containsArabic(logical) ||
      (PLAIN_ARABIC.test(logical) && !/\p{Script=Latin}/u.test(logical))) {
    const text = visualLine(logical, direction);
    return { logical, text, width: measure(text) };
  }

  const isolated = logical.replace(TECH_RUN, token => "\u2066" + token + "\u2069");
  const embedding = getEmbeddingLevels(isolated, direction);
  const visualIndices = getReorderedIndices(isolated, embedding);
  let pos = 0;
  const clusters = graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(isolated), item => ({ text: item.segment, index: item.index }))
    : Array.from(isolated, text => { const item = { text, index: pos }; pos += text.length; return item; });
  const byIndex = [];
  for (const cluster of clusters) {
    for (let i = 0; i < cluster.text.length; i++) byIndex[cluster.index + i] = cluster;
  }
  const seen = new Set();
  const runs = [];
  for (const index of visualIndices) {
    const cluster = byIndex[index];
    if (!cluster || seen.has(cluster)) continue;
    seen.add(cluster);
    if (/^\p{Bidi_Control}+$/u.test(cluster.text)) continue;
    const odd = embedding.levels[cluster.index] & 1;
    const arabicWord = odd && ARABIC_LETTER.test(cluster.text) && /\p{L}/u.test(cluster.text);
    const type = arabicWord ? "arabic" : !odd && !containsArabic(cluster.text) ? "ltr" : "single";
    const previous = runs[runs.length - 1];
    if (type === "arabic" && previous?.type === type &&
        cluster.index + cluster.text.length === previous.start) {
      // Native shaping needs the original logical Arabic word, not reversed
      // characters. Adjacent Latin/numeric characters never enter this run.
      previous.text = cluster.text + previous.text;
      previous.start = cluster.index;
    } else if (type === "ltr" && previous?.type === type && previous.end === cluster.index) {
      previous.text += cluster.text;
      previous.end = cluster.index + cluster.text.length;
    } else {
      // Arabic numeric punctuation can make fontkit reverse an entire number.
      // Position such glyphs separately in their resolved physical order.
      const text = odd && cluster.text.length === 1
        ? getMirroredCharacter(cluster.text) || cluster.text : cluster.text;
      runs.push({ type, text, start: cluster.index, end: cluster.index + cluster.text.length });
    }
  }
  const measured = runs.map(({text}) => ({ text, width: measure(text) }));
  return { logical, text: measured.map(run => run.text).join(""),
    width: measured.reduce((total, run) => total + run.width, 0), runs: measured };
}

function wrapLogicalLines(value, width, measure, buildLine) {
  const maxWidth = Number(width);
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) throw new Error("Invalid maintenance PDF text width");
  const output = [];
  for (const paragraph of String(value ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const direction = baseDirection(paragraph);
    const words = (buildLine
      ? paragraph.match(/\S+(?:[^\S\r\n]+[%\u066A](?!\S))?/gu)
      : paragraph.match(/\S+/gu)) || [];
    let current = "";
    const makeLine = (logical) => {
      if (buildLine) return buildLine(logical, direction, measure);
      const text = visualLine(logical, direction);
      return { logical, text, width: measure(text) };
    };
    const fits = logical => makeLine(logical).width <= maxWidth;
    const flush = () => { if (current) output.push(makeLine(current)); current = ""; };
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (fits(candidate)) { current = candidate; continue; }
      flush();
      if (fits(word)) { current = word; continue; }
      // A long unbroken code/URL/word must be split in LOGICAL order, not after
      // visual reordering. Keep Arabic combining marks with their base glyph.
      const clusters = graphemeSegmenter
        ? Array.from(graphemeSegmenter.segment(word), item => item.segment)
        : Array.from(word);
      for (const cluster of clusters) {
        if (current && !fits(current + cluster)) flush();
        current += cluster;
      }
    }
    flush();
    if (!words.length) output.push(makeLine(""));
  }
  return output;
}

function layoutMaintenanceArabicText(doc, value, width, { fontName, fontSize, lineGap = 1 }) {
  const fonts = doc.__pdfArabicFontNames;
  const arabicFont = /bold|black|heavy|semi|demi/i.test(fontName)
    ? fonts?.bold || fonts?.regular : fonts?.regular;
  // It's better to fail explicitly than silently export mangled Arabic using
  // Helvetica, which has no Arabic glyphs. Existing font bootstrap is unchanged.
  if (!arabicFont) throw new Error("Arabic font unavailable for maintenance PDF");
  try {
    doc.font(arabicFont).fontSize(fontSize);
    return withNativeArabicPdfText(doc, () => {
      const lines = wrapLogicalLines(value, width, text => doc.widthOfString(text), buildMeasuredLine);
      const lineHeight = doc.currentLineHeight(true) + lineGap;
      return {
        isArabic: true,
        align: baseDirection(value) === "rtl" ? "right" : "left",
        lines, lineHeight, height: lines.length * lineHeight,
        arabicFont, fontName, fontSize,
      };
    });
  } finally {
    doc.font(fontName).fontSize(fontSize);
  }
}

function drawMaintenanceArabicText(doc, layout, x, y, width, { align = layout.align, ...options } = {}) {
  try {
    doc.font(layout.arabicFont).fontSize(layout.fontSize);
    withNativeArabicPdfText(doc, () => {
      layout.lines.forEach((line, index) => {
        if (!line.text) return;
        const offset = align === "right" ? width - line.width : align === "center" ? (width - line.width) / 2 : 0;
        // Important: omit `width` altogether. PDFKit creates a LineWrapper
        // when width is set even if lineBreak is false. Explicit coordinates
        // plus lineBreak:false ensure that the measured line is printed ONCE.
        let runX = x + Math.max(0, offset);
        const runY = y + index * layout.lineHeight;
        for (const run of line.runs || [line]) {
          if (/\S/u.test(run.text)) doc.text(run.text, runX, runY, {
            ...options, lineBreak: false,
          });
          runX += run.width;
        }
      });
    });
    doc.x = x;
    doc.y = y + layout.height;
    return doc;
  } finally {
    doc.font(layout.fontName).fontSize(layout.fontSize);
  }
}

module.exports = { wrapLogicalLines, layoutMaintenanceArabicText, drawMaintenanceArabicText };
