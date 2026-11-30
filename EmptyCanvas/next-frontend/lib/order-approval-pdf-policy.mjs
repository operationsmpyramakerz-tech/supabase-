import { createHash } from "node:crypto";

const actions = Object.freeze({
  requestproducts: "orders.review.request_products",
  withdrawproducts: "orders.review.withdraw_products",
  requestmaintenance: "orders.review.request_maintenance",
});
const fields = [
  "id","product_id","product_name","product_url","unit_price","quantity_requested",
  "quantity_edited_by_supervisor","reason","issue_description","priority_level",
  "requested_delivery_date","product_tag","kit_tag","customize_id","serial_number","source_kits",
];
const text = v => String(v ?? "").trim();
const actionFor = v => actions[text(v).toLowerCase().replace(/[^a-z]/g, "")];
const approved = row => text(row.sv_approval).toLowerCase() === "approved";
const archived = row => ["archive","archived"].includes(text(row.status).toLowerCase());

export function orderApprovalPdfInput(rows, ids, kind) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500 || rows.length !== ids.length) return null;
  const first = rows[0], number = text(first.order_number), owner = text(first.team_member_id);
  const action = actionFor(first.order_type);
  if (!/^[1-9][0-9]{0,9}$/.test(number) || !/^[A-Za-z0-9_-]{1,128}$/.test(owner) || !action) return null;
  if (!["pdf","maintenance-pdf"].includes(kind) || (kind === "maintenance-pdf" && action !== actions.requestmaintenance)) return null;
  const requested = new Set(ids.map(text));
  if (requested.size !== rows.length || rows.some(row =>
    !requested.delete(text(row.id)) || text(row.order_number) !== number ||
    text(row.team_member_id) !== owner || actionFor(row.order_type) !== action ||
    !approved(row) || archived(row) || /^\s*created from proposal:/i.test(text(row.issue_description)))) return null;
  const material = rows.map(row => Object.fromEntries(fields.map(key => [key,row[key] ?? null])));
  if (Buffer.byteLength(JSON.stringify(material)) > 500000) return null;
  return {p_number:number, p_owner:owner, p_action:action, p_rows:material};
}

export function validateOrderApprovalPdfCertificate(value, input) {
  if (value === null) return null;
  const invalid = () => { throw new Error("Invalid approval certificate"); };
  const date = v => typeof v === "string" && Number.isFinite(Date.parse(v));
  if (!value || value.orderNumber !== input.p_number || value.actionKey !== input.p_action ||
    !Number.isSafeInteger(value.cycle) || value.cycle < 1 ||
    !["single","parallel","sequential"].includes(value.mode) ||
    !date(value.closedAt) || !/^[a-f0-9]{64}$/.test(value.revision) ||
    !Array.isArray(value.signatures) || value.signatures.length < 1 || value.signatures.length > 30 ||
    (value.mode === "single" && value.signatures.length !== 1)) invalid();
  const versions = new Set(), ordinals = new Set();
  for (const s of value.signatures) {
    if (!s || typeof s.name !== "string" || !s.name.trim() || s.name.length > 320 ||
      !date(s.decidedAt) || Date.parse(s.decidedAt) > Date.parse(value.closedAt) ||
      !/^[1-9][0-9]{0,18}$/.test(s.version) || versions.has(s.version) ||
      !Number.isInteger(s.ordinal) || s.ordinal < 1 || s.ordinal > 30 || ordinals.has(s.ordinal) ||
      typeof s.png !== "string" || s.png.length < 100 || s.png.length > 300000 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(s.png) || !/^[a-f0-9]{64}$/.test(s.digest)) invalid();
    const bytes = Buffer.from(s.png,"base64");
    if (bytes.length < 33 || bytes.subarray(0,8).toString("hex") !== "89504e470d0a1a0a" ||
      bytes.toString("ascii",12,16) !== "IHDR" || bytes.readUInt32BE(16) !== 480 ||
      bytes.readUInt32BE(20) !== 180 || bytes[24] !== 8 || bytes[25] !== 4 ||
      createHash("sha256").update(bytes).digest("hex") !== s.digest) invalid();
    versions.add(s.version); ordinals.add(s.ordinal);
  }
  return value;
}
