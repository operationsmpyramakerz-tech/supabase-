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
    if (target.role === role) add(target).required = Number(target.needed) || 0;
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
