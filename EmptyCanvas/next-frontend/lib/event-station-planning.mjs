import { STAFFING_ROLES, validStaffingDay } from "./event-staffing.mjs";

export function readStationPlan(input, { general = false } = {}) {
  const invalid = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
  const { day, start, end } = input || {};
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!validStaffingDay(day) || typeof start !== "string" || typeof end !== "string" || !time.test(start) || !time.test(end) || start >= end) {
    invalid("Choose an event day and a shift that ends after it starts.");
  }
  const counts = input?.counts;
  const allowed = STAFFING_ROLES.filter(({ id }) => !general || id !== "instructor");
  if (!counts || typeof counts !== "object" || Array.isArray(counts) || Object.keys(counts).some(key => !allowed.some(role => role.id === key))) invalid("Choose valid roles.");
  const needs = allowed.map(({ id }) => ({ role: id, needed: counts[id] ?? 0 }));
  if (needs.some(({ needed }) => !Number.isInteger(needed) || needed < 0 || needed > 100) || !needs.some(({ needed }) => needed > 0)) invalid("Enter at least one role count, from 1 to 100.");
  const quantity = input?.quantity;
  const workingCost = input?.workingCost;
  if (!general && (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000 || !Number.isFinite(workingCost) || workingCost < 0 || workingCost > 100000000)) invalid("Enter a valid project quantity and working cost.");
  return { day, start, end, needs: needs.filter(row => row.needed > 0), quantity, workingCost: general ? 0 : Math.round(workingCost * 100) / 100 };
}
