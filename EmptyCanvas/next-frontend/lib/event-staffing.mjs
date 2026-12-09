export const STAFFING_ROLES = Object.freeze([
  { id: "instructor", label: "Instructors" },
  { id: "usher", label: "Ushers" },
  { id: "organizer", label: "Organizers" },
]);
export const STAFFING_ATTENDANCE = Object.freeze(["present", "late", "absent", "excused"]);

export function validStaffingDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function staffingCoverage(assignments, role, needed) {
  const rows = assignments.filter(item => item.role === role);
  const confirmed = new Set(rows.filter(item => item.response === "confirmed").map(item => item.member_id)).size;
  const pending = new Set(rows.filter(item => item.response === "pending").map(item => item.member_id)).size;
  return { confirmed, pending, missing: Math.max(0, needed - confirmed) };
}
