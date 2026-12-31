export const REPEAT_OPTIONS = ["once", "daily", "weekly"];
export function validReminderInput(input) {
  const local = String(input?.localDateTime || "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) || !REPEAT_OPTIONS.includes(input?.repeat)) return null;
  const date = new Date(local + ":00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,16) !== local) return null;
  return { localDateTime: local, repeat: input.repeat };
}
export function cairoDateTime(value = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(value).map(p=>[p.type,p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
export function cairoLabel(value) {
  return new Intl.DateTimeFormat("en-GB", {timeZone:"Africa/Cairo",dateStyle:"medium",timeStyle:"short",hour12:true}).format(new Date(value));
}
