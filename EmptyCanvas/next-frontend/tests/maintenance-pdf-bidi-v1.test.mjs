import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';

const require = createRequire(import.meta.url);
const { layoutMaintenanceArabicText, drawMaintenanceArabicText } = require('../lib/maintenancePdfTextLayout.js');
const { ensurePdfArabicSupport, enableArabicPdf } = require('../lib/pdfArabicSupport.js');
let PDFDocument;
try { PDFDocument = require('pdfkit'); } catch {}

const cases = [
  ['القدرة 80٪ عند power supply', ['80٪', 'power supply']],
  ['تم ضبط 80% و ٨٠٪ و ۸۰٪', ['80%', '٨٠٪', '۸۰٪']],
  ['من 0.9 إلى 0.10 ثم 12٫75 و ١٢٫٧٥', ['0.9', '0.10', '12٫75', '١٢٫٧٥']],
  ['تاريخ 7/8/2024 والكود RI43-2516-2027', ['7/8/2024', 'RI43-2516-2027']],
  ['تم توصيل power supplyوقد تم التشغيل', ['power supply']],
  ['القيمة 25 mA والجهد 24V والحمل 20 ٪', ['25 mA', '24V', '20 ٪']],
  ['تم تجهيز (كتب الفصل) إلى (Theme Two)', ['(Theme Two)']],
  ['Power Supply تم فحص 80٪ ثم ضبط 20%', ['Power Supply', '80٪', '20%']],
  ['التيار -12.5 mA ثم +0.10 V', ['-12.5 mA', '+0.10 V']],
  ['الكمية 1,234.50 والرقم ١٬٢٣٤٫٥٠', ['1,234.50', '١٬٢٣٤٫٥٠']],
  ['80٪', ['80٪']],
];

test('real embedded font shapes each maintenance mixed-direction run in the correct physical order', { skip: !PDFDocument }, async () => {
  await ensurePdfArabicSupport();
  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  const chunks = [];
  const sink = new Writable({ write(chunk, _, done) { chunks.push(Buffer.from(chunk)); done(); } });
  const finished = new Promise((resolve, reject) => { sink.on('finish', resolve); sink.on('error', reject); });
  doc.pipe(sink);
  assert.ok(enableArabicPdf(doc), 'Arabic font required for this regression');
  const emitted = [];
  const original = doc.text;
  doc.text = function(value, x, y, options) {
    // Inspect the actual embedded-font glyph sequence, not merely source text.
    const glyphs = this._font.layout(String(value), [], false).glyphs;
    emitted.push({ value, x, y, options, visual: glyphs.map(g => String.fromCodePoint(...g.codePoints)).join('') });
    return original.call(this, value, x, y, options);
  };
  const settings = { fontName: 'Helvetica', fontSize: 10 };
  let y = 40;
  for (const [logical, expected] of cases) {
    const layout = layoutMaintenanceArabicText(doc, logical, 480, settings);
    assert.equal(layout.lines.length, 1);
    const [line] = layout.lines;
    assert.equal(line.logical, logical);
    const runs = line.runs || [line];
    assert.ok(runs.every(r => !/\p{Bidi_Control}/u.test(r.text)));
    assert.ok(Math.abs(runs.reduce((sum, r) => sum + r.width, 0) - line.width) < 1e-6);
    emitted.length = 0;
    drawMaintenanceArabicText(doc, layout, 36, y, 480);
    let x = 36 + (layout.align === 'right' ? 480 - line.width : 0);
    let visual = '';
    let i = 0;
    for (const run of runs) {
      if (/\S/u.test(run.text)) {
        const call = emitted[i++];
        assert.equal(call.value, run.text);
        assert.ok(Math.abs(call.x - x) < 1e-6);
        assert.equal(call.y, y);
        assert.equal(call.options.lineBreak, false);
        assert.ok(!('width' in call.options));
        visual += call.visual;
      } else visual += run.text;
      x += run.width;
    }
    assert.equal(i, emitted.length);
    for (const token of expected) assert.ok(visual.includes(token), `${token} not in glyph order: ${visual}`);
    assert.ok(!visual.includes('٪08'));
    assert.ok(!visual.includes('rewop'));
    assert.equal(doc.y, y + layout.height);
    y += layout.height;
  }
  doc.end();
  await finished;
  assert.equal(Buffer.concat(chunks).subarray(0, 5).toString(), '%PDF-');
});

test('spaced percentages do not become detached when a mixed field wraps', { skip: !PDFDocument }, async () => {
  await ensurePdfArabicSupport();
  const doc = new PDFDocument();
  assert.ok(enableArabicPdf(doc));
  const settings = { fontName: 'Helvetica', fontSize: 10 };
  const logical = 'تم فحص الماكينة عند تشغيل المحرك بنسبة 80 ٪ ثم المراجعة';
  for (const width of [75, 95, 115, 175]) {
    const layout = layoutMaintenanceArabicText(doc, logical, width, settings);
    assert.equal(layout.lines.map(line => line.logical).join(' '), logical);
    assert.ok(layout.lines.some(line => line.logical.includes('80 ٪')));
    assert.ok(layout.lines.every(line => line.width <= width + 1e-6));
  }
  doc.end();
});
