import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const require = createRequire(import.meta.url);
const { pipeDeliveryReceiptPDF } = require("../lib/deliveryReceiptPdf.js");
const hasPdfText = !spawnSync("pdftotext", ["-v"]).error;
const normalize = (text) => text.replace(/\s+/g, " ").trim();
const base = {
  orderId: "ORD-TEST-205",
  createdAt: "2026-12-13",
  teamMember: "Test School",
  metaLayout: "teamReasonFirst",
  showReasonTagBar: false,
  groupByReason: false,
  showGrandTotal: true,
  signatureLabels: ["Operations", "Delivered to"],
};

async function exportPdf(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "erp-reason-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pipe = new PassThrough();
  const data = [];
  pipe.on("data", (chunk) => data.push(chunk));
  const finished = new Promise((resolve, reject) => {
    pipe.once("end", resolve);
    pipe.once("error", reject);
  });
  const { preparedBy } = options;
  await pipeDeliveryReceiptPDF({
    ...base,
    rows: [{ idCode: "T100", component: "Sample Widget", qty: 2, unit: 20, total: 40, reason: preparedBy }],
    ...options,
  }, pipe);
  await finished;
  const file = join(dir, "order.pdf");
  await writeFile(file, Buffer.concat(data));
  return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).trimEnd().split("\f");
}

test("order summary prints all text rather than ellipsizing it; table, total and signatures remain below", { skip: !hasPdfText }, async (t) => {
  const reason = "For the Thursday parents meeting, prepare the demo components in advance and confirm the handover with the school team. Final note: confirm the lighting.";
  const [page, ...rest] = await exportPdf(t, { preparedBy: reason });
  assert.equal(rest.length, 0);
  assert.ok(normalize(page).includes(reason));
  assert.doesNotMatch(page, /…/);
  assert.ok(page.indexOf("confirm the lighting.") < page.indexOf("Order ID"));
  assert.ok(page.indexOf("Order ID") < page.indexOf("Sample Widget"));
  assert.match(page, /Grand Total\s+£40\.00/);
  assert.ok(page.indexOf("Grand Total") < page.indexOf("Handover confirmation"));
});

test("a multi-page reason preserves every line, ordered and above the reserved footer", { skip: !hasPdfText }, async (t) => {
  const reasons = Array.from({ length: 95 }, (_, i) => `Log entry ${String(i + 1).padStart(3, "0")} stays visible in this order.`);
  const pages = await exportPdf(t, { preparedBy: reasons.join("\r\n"), documentTitle: "Withdrawal Receipt" });
  assert.ok(pages.length > 1);
  const text = normalize(pages.join(" "));
  let previous = 0;
  for (const line of reasons) {
    const position = text.indexOf(line);
    assert.ok(position > previous, line);
    assert.equal(text.lastIndexOf(line), position, line);
    previous = position;
  }
  assert.ok(text.indexOf("Sample Widget") > previous);
  for (const page of pages) {
    assert.match(page, /Handover confirmation/);
    assert.doesNotMatch(page.split("Handover confirmation")[1], /Log entry/);
  }
});

test("grouped reasons and unbroken references retain their entire text", { skip: !hasPdfText }, async (t) => {
  const ref = "ACIC2026".repeat(50);
  const reason = `Start of reference ${ref} End of reference`;
  const pages = await exportPdf(t, { preparedBy: reason, showReasonTagBar: true, groupByReason: true });
  const text = pages.join(" ").replace(/\s+/g, "");
  assert.equal(text.split(ref).length - 1, 2);
  assert.equal(text.split("Endofreference").length - 1, 2);
  assert.doesNotMatch(text, /…/);
});
