import { GOVERNORATES } from "./event-team-form-fields.mjs";
import { normalizePortalEmail } from "./event-team-portal-links.mjs";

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

// Admin Add Member only: public signup and edits keep their existing rules.
export function addMemberRequiredErrors(data = {}) {
  const errors = {};
  const hasText = value => typeof value === "string" && value.trim().length > 0;
  if (!hasText(data.profilePhotoDataUrl)) errors.profilePhoto = "Upload a profile image.";
  if (!hasText(data.name)) errors.name = "Enter the full name.";
  if (!normalizePortalEmail(data.email)) errors.email = hasText(data.email) ? "Enter a valid email address." : "Enter the email address.";
  if (!hasText(data.phone)) errors.phone = "Enter the mobile number.";
  if (!GOVERNORATES.includes(data.governorate)) errors.governorate = "Select a governorate.";
  if (normalizeRegistrationId(data.nationalId).length !== 14) errors.nationalId = "Enter all 14 digits of the national ID number.";
  if (!hasText(data.idPhotoDataUrl)) errors.idPhoto = "Upload an ID photo.";
  if (!hasText(data.password) || data.password.length < 6 || data.password.length > 128) errors.password = "Use a password between 6 and 128 characters.";
  if (!hasText(data.confirmPassword)) errors.confirmPassword = "Confirm the password.";
  else if (data.confirmPassword !== data.password) errors.confirmPassword = "Passwords do not match.";
  const payment = publicRegistrationPayment(data);
  if (!payment.ok) {
    const method = EVENT_TEAM_PAYMENT_METHODS.find(item => item.field && item.key === data.paymentMethod);
    errors[method?.key || "paymentMethod"] = payment.error;
  }
  return errors;
}
