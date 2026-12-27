// Shared create-only checks. Existing records remain editable even when older
// events predate these required fields.
export const OTHER_EVENT_OPTION = "__new_event_type__";
export const OTHER_GOVERNORATE_OPTION = "__other_governorate__";
const clean = value => String(value ?? "").trim();
export function eventGovernorateValue(selected, custom) {
  return clean(selected === OTHER_GOVERNORATE_OPTION ? custom : selected);
}
export function validateEventCreation(input = {}, isLocationValid = () => false) {
  const v = (camel, snake = camel) => input[camel] ?? input[snake];
  const error = (field, message) => ({field, message});
  for (const [field, alias, label, max] of [
    ["eventName","event_name","Event Name",240],
    ["eventType","event_type","Event Type",80],
    ["eventStartDate","event_start_date","Start Date & Time"],
    ["eventEndDate","event_end_date","End Date & Time"],
    ["organizationName","organization_name","School / Organization",240],
    ["governorate","governorate","Governorate",120],
    ["locationUrl","location_url","Location Link",1000],
    ["contactPerson","contact_person","Contact Person",160],
    ["contactPhone","contact_phone","Contact Phone",80],
    ["expectedAttendees","expected_attendees","Expected Attendees"],
    ["audience","audience","Audience Profile",1000],
  ]) {
    const value=clean(v(field,alias));
    if (!value) return error(field,`${label} is required.`);
    if (max && value.length>max) return error(field,`${label} must be ${max} characters or fewer.`);
  }
  const start=Date.parse(clean(v("eventStartDate","event_start_date")));
  const end=Date.parse(clean(v("eventEndDate","event_end_date")));
  if (!Number.isFinite(start)) return error("eventStartDate","Enter a valid start date and time.");
  if (!Number.isFinite(end) || end<start) return error("eventEndDate","End date and time cannot be before the start date and time.");
  const governorate=clean(v("governorate"));
  if (governorate===OTHER_GOVERNORATE_OPTION || /^other$/i.test(governorate)) return error("governorate","Enter the governorate name.");
  if (!isLocationValid(clean(v("locationUrl","location_url")))) return error("locationUrl","Enter a valid Google Maps location link.");
  const phone=clean(v("contactPhone","contact_phone"));
  if (!/^\+?[0-9 ()-]+$/.test(phone) || phone.replace(/\D/g,"").length<7) return error("contactPhone","Enter a valid contact phone number.");
  const email=clean(v("contactEmail","contact_email"));
  if (email.length>200) return error("contactEmail","Contact Email must be 200 characters or fewer.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error("contactEmail","Enter a valid contact email address.");
  const count=Number(v("expectedAttendees","expected_attendees"));
  if (!Number.isInteger(count) || count<0 || count>1000000) return error("expectedAttendees","Enter a whole number of attendees from 0 to 1,000,000.");
  return null;
}
