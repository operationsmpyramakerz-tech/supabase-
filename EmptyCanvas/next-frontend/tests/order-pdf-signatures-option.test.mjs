import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { encodeSignaturePng, SIGNATURE_PIXELS, SIGNATURE_WIDTH } from "../lib/signature-image-policy.mjs";

const require = createRequire(import.meta.url);
const { pipeDeliveryReceiptPDF } = require("../lib/deliveryReceiptPdf.js");
const { pipeMaintenanceReceiptPDF } = require("../lib/maintenanceReceiptPdf.js");
const pixels = Buffer.alloc(SIGNATURE_PIXELS);
for (let x = 40; x < 440; x++) for (let j = 0; j < 4; j++) pixels[(78 + Math.floor(Math.sin(x / 28) * 16) + j) * SIGNATURE_WIDTH + x] = 255;
const ink = encodeSignaturePng(pixels.toString("base64"));
const when = "2026-12-14T06:00:00Z";
const cert = {
  orderNumber: "206", actionKey: "orders.review.request_products", cycle: 1, mode: "single",
  closedAt: when, revision: "a".repeat(64),
  signatures: [{ ...ink, name: "Review Signer", ordinal: 1, decidedAt: when, version: "1" }],
};
const base = { orderId: "ORD-206", teamMember: "Test school", createdAt: when };
const missingPdfText = Boolean(spawnSync("pdftotext", ["-v"]).error);
const hasPdfImages = !spawnSync("pdfimages", ["-v"]).error;
async function pdf(t, pipe, options) {
  const dir = await mkdtemp(join(tmpdir(), "order-signatures-option-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = new PassThrough();
  const chunks = [];
  out.on("data", chunk => chunks.push(chunk));
  const ended = new Promise((resolve, reject) => { out.once("end", resolve); out.once("error", reject); });
  await pipe({ ...base, ...options }, out);
  await ended;
  const file = join(dir, "order.pdf");
  await writeFile(file, Buffer.concat(chunks));
  return {
    text: execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }),
    images: hasPdfImages ? execFileSync("pdfimages", ["-list", file], { encoding: "utf8" }).trim().split("\n").length - 2 : null,
  };
}

test("ordinary exports can omit both handover fields and embedded approval ink", { skip: missingPdfText }, async (t) => {
  const options = {
    rows: [{ idCode: "A001", component: "Example Component", qty: 2, unit: 30, total: 60 }],
    grandTotal: 60, showGrandTotal: true, signatureLabels: ["Operations", "Delivered to"],
    approvalCertificate: cert,
  };
  for (const approvalCertificateLayout of ["appendix", "compact"]) {
    const signed = await pdf(t, pipeDeliveryReceiptPDF, { ...options, approvalCertificateLayout });
    const unsigned = await pdf(t, pipeDeliveryReceiptPDF, { ...options, approvalCertificateLayout, includeSignatures: false });
    assert.match(signed.text, /Handover confirmation/);
    assert.match(signed.text, /Review Signer/);
    assert.match(unsigned.text, /Example Component/);
    assert.match(unsigned.text, /Grand Total/);
    assert.doesNotMatch(unsigned.text, /Handover confirmation|Review Signer|SIGNATURE|Electronic approval record/i);
    if (hasPdfImages) assert.ok(signed.images > unsigned.images);
  }
});

test("maintenance report and template keep their content with the signature footer disabled", { skip: missingPdfText }, async (t) => {
  const options = {
    approvalCertificate: { ...cert, actionKey: "orders.review.request_maintenance" },
    componentLogs: [{ component: "Laser Machine", serialNumber: "A00015", issueDescription: "Weak beam",
      actualIssueDescription: "Mirror alignment", resolutionMethod: "On-site", technicianName: "Repair Technician",
      repairAction: "Recheck the beam alignment.", logLabel: "Log One" }],
    checklist: ["Verify alignment"],
  };
  for (const template of [false, true]) {
    const signed = await pdf(t, pipeMaintenanceReceiptPDF, { ...options, template, includeSignatures: true });
    const unsigned = await pdf(t, pipeMaintenanceReceiptPDF, { ...options, template, includeSignatures: false });
    assert.match(signed.text, /Technician Signature/);
    assert.match(signed.text, /Machine Owner Signature/);
    assert.match(unsigned.text, /Maintenance Report/);
    assert.match(unsigned.text, /Laser Machine/);
    assert.doesNotMatch(unsigned.text, /Technician Signature|Machine Owner Signature|Review Signer/);
    if (!template) {
      assert.match(signed.text, /Review Signer/);
      assert.match(unsigned.text, /Recheck the beam alignment/);
      if (hasPdfImages) assert.ok(signed.images > unsigned.images);
    }
  }
});

test("handoff PDFs can show both authorized review and accounts approvals; procurement uses blank fields", { skip: missingPdfText }, async (t) => {
  const certificate = { signatures: [...cert.signatures, { ...ink, name: "Finance Signer", ordinal: 31, role: "accounts", decidedAt: when }] };
  const options = { rows: [{ component: "Example Part", qty: 1 }] };
  const signed = await pdf(t, pipeDeliveryReceiptPDF, { ...options, approvalCertificate: certificate, approvalCertificateLayout: "compact" });
  assert.match(signed.text, /ACCOUNTS APPROVAL/);
  assert.match(signed.text, /Review Signer/);
  assert.match(signed.text, /Finance Signer/);
  const procurement = await pdf(t, pipeDeliveryReceiptPDF, { ...options, signatureLabels: ["Procurement", "Warehouse"] });
  assert.match(procurement.text, /Handover confirmation/);
  assert.match(procurement.text, /Procurement\s+Warehouse/);
  assert.doesNotMatch(procurement.text, /Finance Signer|Review Signer/);
});

test("approval signatures and blank footer fields are independent in ordinary and maintenance PDFs", { skip: missingPdfText }, async (t) => {
  const reports = [
    [pipeDeliveryReceiptPDF, {
      rows: [{ idCode: "A002", component: "Test Drill", qty: 3, unit: 10, total: 30 }],
      signatureLabels: ["Operations", "Delivered to"], approvalCertificate: cert,
      approvalCertificateLayout: "compact",
    }, /Handover confirmation/, /Test Drill/],
    [pipeMaintenanceReceiptPDF, {
      approvalCertificate: { ...cert, actionKey: "orders.review.request_maintenance" },
      componentLogs: [{ component: "Lab Printer", issueDescription: "Extruder stops", repairAction: "Check the feed", logLabel: "Log One" }],
    }, /Technician Signature|Machine Owner Signature/, /Lab Printer/],
  ];
  for (const [renderer, options, footer, content] of reports) {
    const cases = [];
    for (const includeApprovalSignatures of [true, false]) {
      for (const includeFooterSignatures of [true, false]) {
        const result = await pdf(t, renderer, { ...options, includeApprovalSignatures, includeFooterSignatures });
        assert.match(result.text, content);
        assert.equal(/Review Signer/.test(result.text), includeApprovalSignatures);
        assert.equal(footer.test(result.text), includeFooterSignatures);
        cases.push(result);
      }
    }
    if (hasPdfImages) {
      assert.ok(cases[0].images > cases[2].images);
      assert.ok(cases[1].images > cases[3].images);
    }
    const legacy = await pdf(t, renderer, { ...options, includeSignatures: false, includeFooterSignatures: true });
    assert.match(legacy.text, footer);
    assert.doesNotMatch(legacy.text, /Review Signer/);
  }
});
