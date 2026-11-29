import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
let PDFDocument;
try { PDFDocument = require('pdfkit'); } catch {}
const sourceUrl = new URL('../lib/maintenanceReceiptPdf.js', import.meta.url);
const item = {
  component: 'Laser Machine', serialNumber: 'RI43-2516-2027',
  issueDescription: 'The laser beam is too weak to cut through the material.',
  actualIssueDescription: 'Weak beam', resolutionMethod: 'On-site',
  technicianName: 'Test technician', loggedAt: '2026-11-24T10:08:00Z', logLabel: 'Log One',
  repairAction: 'Inspected the machine.',
};
const fixture = {
  orderId: 'ORD-158-TEST', teamMember: 'Test school', createdAt: '2026-11-22T13:51:00Z',
  componentLogs: [item],
};
const part = n => ({ name: `Replacement part ${String(n).padStart(3, '0')}`, unit: 20, qty: 1, total: 20 });

async function render(params) {
  let doc;
  class TracedDocument extends PDFDocument {
    constructor(...args) { super(...args); doc = this; }
    addPage(...args) {
      const result = super.addPage(...args);
      (this.tracedPages ||= []).push(this.page);
      return result;
    }
    text(value, x, y, ...rest) {
      (this.tracedText ||= []).push({ page: this.page, value: String(value), y: typeof y === 'number' ? y : this.y });
      return super.text(value, x, y, ...rest);
    }
    roundedRect(x, y, w, h, ...rest) {
      (this.tracedRects ||= []).push({ page: this.page, y, h });
      return super.roundedRect(x, y, w, h, ...rest);
    }
  }
  const loaded = { exports: {} };
  const localRequire = name => name === 'pdfkit' ? TracedDocument :
    name.startsWith('./') ? require('../lib/' + name.slice(2)) : require(name);
  vm.runInNewContext(readFileSync(sourceUrl, 'utf8'), {
    module: loaded, exports: loaded.exports, require: localRequire, process, console, Date, Number, String, Map, Array, Math,
  });
  const chunks = [];
  const stream = new Writable({ write(chunk, enc, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
  await loaded.exports.pipeMaintenanceReceiptPDF(params, stream);
  const buffer = Buffer.concat(chunks);
  assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
  assert.match(buffer.toString('latin1'), new RegExp(String.raw`/Count\s+${doc.tracedPages.length}\b`));
  return { doc, buffer };
}

function assertEveryPageHasContent(doc, { template = false } = {}) {
  assert.ok(doc.tracedPages.length >= 1);
  for (const page of doc.tracedPages) {
    const calls = doc.tracedText.filter(call => call.page === page);
    assert.ok(calls.some(call => call.value === 'Maintenance Report'), 'unexpected implicit page without header');
    assert.ok(calls.some(call => call.value === 'Signatures'), 'every page retains signatures');
    assert.ok(calls.some(call => template
      ? /Machine Details|Spare Parts/.test(call.value)
      : /^Log (One|Two|\d+)/.test(call.value)), 'header/signature-only page');
    if (!template) {
      const signatureY = page.height - page.margins.bottom - 88;
      for (const rect of doc.tracedRects.filter(rect => rect.page === page && rect.y < signatureY)) {
        assert.ok(rect.y + rect.h <= signatureY - 7.5, `content overlaps signature footer: ${rect.y + rect.h}`);
      }
    }
  }
}

test('a long repair report starts with log content, preserves all lines, dates, spare parts and page numbers', { skip: !PDFDocument }, async () => {
  const lines = Array.from({length: 42}, (_, i) => `Repair line ${String(i + 1).padStart(3, '0')}: inspect the optical path and record measurements.`);
  const { doc } = await render({ ...fixture, componentLogs: [{
    ...item, repairAction: lines.join('\n'), sparePartsNeeded: [part(1)],
  }] });
  assertEveryPageHasContent(doc);
  assert.ok(doc.tracedPages.length > 1 && doc.tracedPages.length <= 4);
  const firstPage = doc.tracedText.filter(call => call.page === doc.tracedPages[0]);
  assert.ok(firstPage.some(call => call.value === 'Machine Details'));
  for (const line of lines) {
    const marker = line.split(':')[0];
    assert.equal(doc.tracedText.filter(call => call.value.includes(marker)).length, 1, marker);
  }
  assert.equal(doc.tracedText.filter(call => call.value === 'Replacement part 001').length, 1);
  assert.ok(doc.tracedText.some(call => call.value === 'Log Date'));
  assert.ok(doc.tracedText.some(call => call.value === 'Request Date'));
});

test('oversized mixed Arabic/English repair fields retain their logical lines across pages', { skip: !PDFDocument }, async () => {
  const markers = Array.from({length: 100}, (_, i) => `CHECK${String(i + 1).padStart(3, '0')}`);
  const repairAction = markers.map(marker => `تم فحص الماكينة ${marker} Power Supply 24V`).join('\n');
  const { doc } = await render({ ...fixture, componentLogs: [{ ...item, repairAction }] });
  assertEveryPageHasContent(doc);
  assert.ok(doc.tracedPages.length > 2 && doc.tracedPages.length <= 8);
  for (const marker of markers) {
    assert.equal(doc.tracedText.filter(call => call.value.includes(marker)).length, 1, marker);
  }
  const arabic = doc.tracedText.filter(call => /CHECK\d{3}/.test(call.value));
  assert.ok(arabic.every(call => call.value.includes('Power Supply 24V') &&
    doc.tracedText.some(other => other.page === call.page && other.y === call.y &&
      other.value.includes('تم'))));
});

test('large checklist and spare parts tables paginate without blank pages or omitted rows', { skip: !PDFDocument }, async () => {
  const checklist = Array.from({length: 45}, (_, i) => `Checklist entry ${String(i + 1).padStart(3, '0')}`);
  const parts = Array.from({length: 50}, (_, i) => part(i + 1));
  const { doc } = await render({ ...fixture, componentLogs: [{
    ...item, maintenanceChecklist: checklist, sparePartsNeeded: parts,
  }] });
  assertEveryPageHasContent(doc);
  assert.ok(doc.tracedPages.length <= 9);
  for (const label of [...checklist, ...parts.map(p => p.name)]) {
    assert.equal(doc.tracedText.filter(call => call.value === label).length, 1, label);
  }
  assert.equal(doc.tracedText.filter(call => call.value === 'EGP 1000.00').length, 1);
  assert.ok(doc.tracedText.some(call => call.value === 'Subtotal'));
});

test('normal single-page reports and multiple logs retain their regular order and design', { skip: !PDFDocument }, async () => {
  const { doc } = await render(fixture);
  assertEveryPageHasContent(doc);
  assert.equal(doc.tracedPages.length, 1);
  const second = await render({ ...fixture, componentLogs: [item, {
    ...item, logLabel: 'Log Two', logIndex: 1, repairAction: Array(43).fill('Recorded a detailed repair result.').join('\n'),
  }] });
  assertEveryPageHasContent(second.doc);
  assert.equal(second.doc.tracedText.filter(call => call.value === 'Log One').length, 1);
  assert.equal(second.doc.tracedText.filter(call => call.value === 'Log Two').length, 1);
});

test('ordinary maintenance templates still generate printable content on every page', { skip: !PDFDocument }, async () => {
  const { doc } = await render({ ...fixture, template: true });
  assertEveryPageHasContent(doc, { template: true });
  assert.ok(doc.tracedPages.length <= 3);
  assert.ok(doc.tracedText.some(call => call.value === 'Spare Parts Needed'));
  assert.ok(doc.tracedText.some(call => call.value === 'Spare Parts Replaced'));
});

test('ORD-158-style repair narrative with one requested spare part has no empty leading page', { skip: !PDFDocument }, async () => {
  const repairAction = [
    'تم قياس التيار الخارج من power supply ومراجعة قيم الحفر والقطع عند 20% و 80%.',
    'وقد تم التأكد من نظافة العدسة الخاصة بانبوب الشعاع وباقي مرايات الماكينة.',
    'تم وضع قطعة كرتون امام مخرج انبوب الشعاع ولم يكن هناك تأثير واضح.',
    'ملاحظات:',
    'لون اضاءة تفاعل الغاز داخل الانبوب ابيض مائل الى البنفسجي الخفيف عند power 80%.',
    'تاريخ انتاج الانبوب 7/8/2024.',
    'من الفحص الظاهر تبين ان الانبوب ضعيف ويحتاج الى تغيير.',
  ].join('\n');
  const { doc } = await render({ ...fixture, componentLogs: [{
    ...item, actualIssueDescription: 'ضعف في الشعاع', repairAction,
    sparePartsNeeded: [{ name: 'Laser Tube (40 watt) (72 cm length) (5 cm diameter)', qty: 1, unit: 7000, total: 7000 }],
  }] });
  assertEveryPageHasContent(doc);
  assert.ok(doc.tracedText.some(call => call.value === 'Laser Tube (40 watt) (72 cm length) (5 cm diameter)'));
  assert.ok(doc.tracedText.some(call => call.value === 'Spare Parts Needed'));
  assert.ok(doc.tracedPages.length <= 2);
});
