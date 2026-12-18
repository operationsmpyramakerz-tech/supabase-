export const EVENT_HISTORY_ACTIONS = Object.freeze({
  created: "Event created",
  edited: "Event edited",
  status_changed: "Status updated",
  archived: "Event archived",
  deleted: "Event deleted",
  restored: "Event restored",
});

const clean = (value, max) => String(value ?? "").trim().slice(0, max);
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function eventHistoryActorHeaders(account) {
  const id = clean(account?.teamMemberId || account?.userSupabaseId || account?.id, 100);
  if (!uuid.test(id)) return {};
  const name = Array.from(clean(account?.name || account?.username, 400)).slice(0, 160).join("");
  return {
    "x-erp-event-actor-id": id,
    // HTTP headers are ASCII bytes. Encode names without dropping Arabic.
    ...(name ? { "x-erp-event-actor-name": new URLSearchParams({n:name}).toString().slice(2) } : {}),
  };
}

function actorName(value) {
  return clean(new URLSearchParams(`n=${value || ""}`).get("n"), 160);
}
export function eventHistoryEntries(rows, event, limit = 100) {
  const items = rows.filter(row => Object.hasOwn(EVENT_HISTORY_ACTIONS, row.action)).map(row => ({
    id: String(row.id), action: row.action, at: row.recorded_at,
    actor: actorName(row.actor_name_encoded) || (row.action === "created" ? clean(event.requesterName, 160) : ""),
    fromStatus: clean(row.from_status, 32), toStatus: clean(row.to_status, 32),
  }));
  // Older records only supply the actual creation metadata, not inferred edits
  // or a timestamp/actor from their present status.
  if (rows.length < limit && !items.some(item => item.action === "created") && event.createdAt) {
    items.push({ id:"creation", action:"created", at:event.createdAt, actor:clean(event.requesterName, 160) });
  }
  return items;
}
