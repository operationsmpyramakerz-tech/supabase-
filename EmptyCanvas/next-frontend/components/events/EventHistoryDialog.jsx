"use client";

import { useEffect, useState } from "react";
import { HistoryTimelineDialog } from "../orders/OrderHistoryTimeline";
import { EVENT_HISTORY_ACTIONS } from "../../lib/event-history-policy.mjs";
import { eventExecutionLabel } from "../../lib/event-confirmation.mjs";
const eventHistoryClock = new Intl.DateTimeFormat("en-GB", {timeZone:"Africa/Cairo",hour:"numeric",minute:"2-digit",hour12:true});

const eventIcons = {
  created: ["calendar", "neutral"],
  edited: ["edit-2", "neutral"],
  status_changed: ["activity", "neutral"],
  archived: ["archive", "neutral"],
  deleted: ["trash-2", "danger"],
  restored: ["rotate-ccw", "neutral"],
};
const actionDefinitions = Object.fromEntries(Object.entries(EVENT_HISTORY_ACTIONS).map(([action,label]) =>
  [action, [label, ...(eventIcons[action] || ["clock", "neutral"])]]));
const labelForStatus = eventExecutionLabel;

function timelineEntries(result) {
  // The server returns newest first. Reverse before the stable sort so actions
  // with the same recorded time keep their original insertion order.
  return (Array.isArray(result?.entries) ? [...result.entries].reverse() : [])
    .filter(entry => entry && Object.hasOwn(actionDefinitions, entry.action) && typeof entry.id === "string")
    .map(entry => ({
      ...entry,
      at: Number.isFinite(Date.parse(entry.at)) ? entry.at : null,
      detail: entry.fromStatus && entry.toStatus ? `${labelForStatus(entry.fromStatus)} → ${labelForStatus(entry.toStatus)}` : null,
    }))
    .sort((a,b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
}

export default function EventHistoryDialog({ event, onClose, sheetViewport }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setResult(null); setError("");
    fetch(`/next/api/events/${encodeURIComponent(event.id)}?history=1`, {
      credentials:"same-origin", cache:"no-store", signal:controller.signal,
    }).then(async response => {
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.entries)) throw new Error(data.error || "Could not load event history.");
      if (!controller.signal.aborted) setResult(data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message || "Could not load event history.");
    });
    return () => controller.abort();
  }, [event.id, retry]);


  return <HistoryTimelineDialog title="Event History" label={event.eventCode || event.eventName}
    onClose={onClose} closeOnEscape sheetViewport={sheetViewport} events={timelineEntries(result)}
    loaded={Boolean(result)} error={error} onRetry={() => setRetry(v => v + 1)}
    actionDefinitions={actionDefinitions} formatTime={value => eventHistoryClock.format(value).replace(/\b(am|pm)\b/gi, v=>v.toUpperCase())} emptyMessage="No recorded actions for this event."
    notice={result && !result.available ? "History recording isn’t enabled yet. Existing creation details are shown if available." : null}
    trailingNotice={result?.truncated ? "Showing the latest 100 entries." : null} />;
}
