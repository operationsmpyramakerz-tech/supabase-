export const EVENT_TEAM_PAYMENT_METHODS = Object.freeze([
  { key: "instapay", label: "InstaPay", field: "InstaPay number" },
  { key: "wallet", label: "Mobile wallet", field: "Mobile wallet number" },
  { key: "none", label: "No payment method", field: "" },
]);

export function normalizeRegistrationId(value) {
  return String(value ?? "")
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/\D+/g, "");
}

export function publicRegistrationPayment(body = {}) {
  const method = EVENT_TEAM_PAYMENT_METHODS.find(item => item.key === body.paymentMethod);
  if (!method) return { ok: false, error: "Choose a payment method or select No payment method." };
  const raw = method.key === "none" ? "" : body[method.key];
  const value = typeof raw === "string" ? raw.replace(/\s+/g, "") : "";
  if (method.field && (!value || /[\u0000-\u001f\u007f]/.test(value) || value.length > 120)) {
    return { ok: false, error: `Enter your ${method.field}.` };
  }
  return { ok: true, method: method.key, instapay: method.key === "instapay" ? value : "", wallet: method.key === "wallet" ? value : "" };
}
