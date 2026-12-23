// Keep the existing persisted execution states; confirmation is a display grouping.
export function eventConfirmation(value) {
  const status = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (status === "cancelled") return "cancelled";
  if (status === "in_progress" || status === "completed" || status === "confirmed") return "confirmed";
  return "pending";
}
export function eventConfirmationLabel(value) {
  return { pending: "Pending Confirmation", confirmed: "Confirmed", cancelled: "Cancelled" }[eventConfirmation(value)];
}


// Execution labels are independent of the old confirmation display grouping.
export function eventExecutionLabel(value) {
  const status = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (status === "in_progress" || status === "confirmed") return "In Progress";
  if (status === "completed") return "Done";
  if (status === "cancelled") return "Cancelled";
  return "Pending Confirmation";
}
