const timePart = /^(\d\d:\d\d)(?::(\d\d)(?:\.(\d+))?)?$/;
export function shiftTime(value) {
  const match = String(value || "").match(timePart);
  if (!match) return "";
  const [, minutes, seconds, fraction] = match;
  const sub = (fraction || "").replace(/0+$/, "");
  return sub ? `${minutes}:${seconds}.${sub}` : seconds && seconds !== "00" ? `${minutes}:${seconds}` : minutes;
}
export function coverageShifts(targets, assignments, role) {
  const map = new Map();
  function add(row) {
    const station = String(row.station ?? "").trim();
    const start = shiftTime(row.starts_at), end = shiftTime(row.ends_at);
    const key = JSON.stringify([station.toLowerCase(),start,end]);
    if (!map.has(key)) map.set(key,{ key,station,start,end,required:0,rows:[] });
    return map.get(key);
  }
  for (const target of targets || []) {
    if (target.role === role) {
      const slot = add(target);
      slot.required = Number(target.needed) || 0;
      if (target.agenda_slot_id) slot.agendaSlotId = target.agenda_slot_id;
    }
  }
  for (const row of assignments || []) {
    if (row.role === role) add(row).rows.push(row);
  }
  return [...map.values()].map(slot => {
    const confirmed = new Set(), pending = new Set();
    for (const item of slot.rows) {
      if (item.response === "confirmed") confirmed.add(item.member_id);
      if (item.response === "pending") pending.add(item.member_id);
    }
    for (const id of confirmed) pending.delete(id);
    return { ...slot, confirmed:confirmed.size, pending:pending.size, missing:Math.max(0,slot.required-confirmed.size) };
  }).sort((a,b) => a.start.localeCompare(b.start) || a.station.localeCompare(b.station) || a.end.localeCompare(b.end));
}

// Keep each shift/role independent: overstaffing one cannot cover another.
export function coverageForDay(targets, assignments, roles) {
  return roles.flatMap(role => coverageShifts(targets, assignments, role)
    .filter(slot => slot.required > 0)
    .map(({ key, station, start, end, required, confirmed, missing, agendaSlotId }) => ({
      key, role, station, start, end, required, confirmed, missing, ...(agendaSlotId ? { agendaSlotId } : {}),
    })));
}

export function summarizeCoverage(slots) {
  return slots.reduce((total, slot) => ({
    required: total.required + slot.required,
    covered: total.covered + Math.min(slot.confirmed, slot.required),
    missing: total.missing + slot.missing,
  }), { required: 0, covered: 0, missing: 0 });
}

export function groupStationShifts(slots) {
  const stations = new Map();
  for (const slot of slots) {
    const key = slot.station.trim().toLowerCase();
    if (!stations.has(key)) stations.set(key, { station: slot.station, shifts: new Map() });
    const shifts = stations.get(key).shifts;
    if (!shifts.has(slot.key)) shifts.set(slot.key, { key: slot.key, start: slot.start, end: slot.end, roles: [] });
    shifts.get(slot.key).roles.push(slot);
  }
  return new Map([...stations].map(([key, { station, shifts }]) => [key, {
    station, shifts: [...shifts.values()].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end)),
  }]));
}

// Legacy General Team positions may span multiple shifts; do not present these
// as unique people or add them to the current daily requirements.
export function dayGeneralTeamCoverage(slots) {
  const byRole = new Map();
  for (const slot of slots) {
    if (String(slot.station || "").trim()) continue;
    const total = byRole.get(slot.role) || { role:slot.role, required:0, confirmed:0 };
    total.required += slot.required;
    total.confirmed += Math.min(slot.confirmed, slot.required);
    byRole.set(slot.role, total);
  }
  return [...byRole.values()];
}
