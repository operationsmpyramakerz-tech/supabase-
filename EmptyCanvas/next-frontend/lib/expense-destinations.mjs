export const OTHER_DESTINATION_ID = "__expense_other_destination__";
export const MAX_EXPENSE_DESTINATIONS = 100;
const text = value => typeof value === "string" ? value.trim() : "";
const invalid = message => Object.assign(new Error(message), { status: 400 });
const manualText = value => text(value).replace(/\s+/g, " ");

export function expenseDestinationSelection(payload, { allowManual = true, allowMultiple = true } = {}) {
  const raw = Object.hasOwn(payload, "destinationUserIds") ? payload.destinationUserIds
    : [payload.destinationUserId].filter(Boolean);
  if (!Array.isArray(raw) || raw.length > MAX_EXPENSE_DESTINATIONS ||
    raw.some(value => typeof value !== "string" || !value.trim() || value.length > 200)) {
    throw invalid("Invalid destination selection.");
  }
  const ids = [...new Set(raw.map(text))];
  if (!ids.length) throw invalid("Destination is required.");
  if (!allowMultiple && ids.length !== 1) throw invalid("Multiple destinations are only available for Cash Out expenses.");
  const isManual = ids.includes(OTHER_DESTINATION_ID);
  if (isManual && !allowManual) throw invalid("Other destination is only available for Cash Out expenses.");
  const manualName = isManual ? manualText(payload.destinationManualName) : "";
  if (isManual && !manualName) throw invalid("Write the destination manually.");
  if (manualName.length > 160) throw invalid("Destination must be 160 characters or fewer.");
  return { ids, manualName };
}

export function resolveExpenseDestinations(selection, directory, existing = []) {
  const known = new Map(existing.filter(entry => entry.id && entry.name).map(entry => [entry.id, entry.name]));
  for (const member of directory) {
    if (member.id && member.name) known.set(member.id, member.name);
  }
  return selection.ids.map(id => {
    if (id === OTHER_DESTINATION_ID) return { id: null, name: selection.manualName };
    const name = known.get(id);
    if (!name) throw invalid("Select valid destination users.");
    return { id, name };
  });
}

export function expenseDestinationColumns(entries) {
  return {
    destination_user_id: entries.length === 1 ? entries[0].id : null,
    destination_user_name: entries.map(entry => entry.name).join(", "),
    destination_entries: entries,
  };
}

// Only use structured entries if they agree with the legacy projection. An
// older app version can still change the legacy fields during a rollback.
export function readExpenseDestinationEntries(entries, oldId, oldName) {
  if (!Array.isArray(entries) || !entries.length || entries.length > MAX_EXPENSE_DESTINATIONS ||
      entries.some(entry => !entry || !text(entry.name) ||
        !(entry.id === null || (text(entry.id) && entry.id !== OTHER_DESTINATION_ID)))) return [];
  const projected = expenseDestinationColumns(entries);
  return text(projected.destination_user_id) === text(oldId) &&
    text(projected.destination_user_name) === text(oldName) ? entries.map(({id,name}) => ({id,name})) : [];
}

export function expenseDestinationsForEdit(item, allowManual) {
  const entries = Array.isArray(item.destinationEntries) && item.destinationEntries.length ? item.destinationEntries
    : item.destinationUserId ? [{ id: item.destinationUserId, name: item.destinationUserName }]
      : allowManual && item.destinationUserName ? [{ id: null, name: item.destinationUserName }] : [];
  return { entries, ids: entries.map(entry => entry.id || (allowManual ? OTHER_DESTINATION_ID : "")).filter(Boolean),
    manualName: allowManual ? entries.find(entry => !entry.id)?.name || "" : "" };
}

export function expenseDestinationGroupKey(item) {
  const normName = name => text(name).normalize("NFKC").toLowerCase();
  const entries = item?.destinationEntries;
  if (Array.isArray(entries) && entries.length) {
    const keys = entries.map(entry => entry.id ? ["id", entry.id] : ["name", normName(entry.name)]);
    return keys.length === 1 ? keys[0] : ["set", keys.map(key => JSON.stringify(key)).sort()];
  }
  return item?.destinationUserId ? ["id", item.destinationUserId] : ["name", normName(item?.destinationUserName)];
}
