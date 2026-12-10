export const MAX_PIASTRES = 100000000;
export function parsePayoutAmount(value) {
  // Support Arabic keyboards as well as English decimals, not floating-point arithmetic.
  const clean = String(value ?? "").trim().replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) % 16)).replace("٫", ".");
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(clean)) return null;
  const [egp, fraction = ""] = clean.split(".");
  const valueInPiastres = Number(egp) * 100 + Number(fraction.padEnd(2, "0"));
  return valueInPiastres <= MAX_PIASTRES ? valueInPiastres : null;
}
export function payoutMoney(cents) {
  return new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
}
export function attendedForPayout(row) {
  return row?.response === "confirmed" && ["present", "late"].includes(row.attendance);
}
export function readyForPayout(row) {
  return attendedForPayout(row) && row.state === "approved" && row.approvedAttendance === row.attendance
    && Number.isInteger(row.amount) && row.amount > 0 && row.amount <= MAX_PIASTRES;
}
export function paymentSheetRows(rows) {
  return (Array.isArray(rows) ? rows : []).filter(readyForPayout);
}
