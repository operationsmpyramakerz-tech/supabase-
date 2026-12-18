"use client";

import { useEffect, useId, useRef, useState } from "react";
import EventIcon from "./EventIcon";
import { HistoryIcon } from "../orders/OrderHistoryTimeline";
import { EVENT_HISTORY_ACTIONS } from "../../lib/event-history-policy.mjs";
import { eventConfirmationLabel } from "../../lib/event-confirmation.mjs";

const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone:"Africa/Cairo", day:"numeric", month:"short", year:"numeric",
  hour:"2-digit", minute:"2-digit", hourCycle:"h23",
});
const labelForStatus = status => status === "completed" ? "Completed" : eventConfirmationLabel(status);

export default function EventHistoryDialog({ event, onClose }) {
  const ref = useRef(null);
  const titleId = useId();
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const modal = ref.current;
    if (!modal || modal.open) return;
    modal.showModal();
    return () => { if (modal.open) modal.close(); };
  }, []);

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

  return <dialog ref={ref} className="event-history-native" aria-labelledby={titleId}
    onCancel={e=>{ e.preventDefault(); onClose(); }} onClick={e=>{ if (e.target===e.currentTarget) onClose(); }}>
    <div className="event-history-surface">
      <header>
        <span aria-hidden="true"><HistoryIcon /></span>
        <div><h2 id={titleId}>Event History</h2><small>{event.eventCode || event.eventName}</small></div>
        <button type="button" autoFocus aria-label="Close history" onClick={onClose}><EventIcon name="x"/></button>
      </header>
      {!result && !error && <p role="status">Loading history…</p>}
      {error && <p role="alert">{error} <button type="button" onClick={()=>setRetry(v=>v+1)}>Retry</button></p>}
      {result && !result.available && <p>History recording isn’t enabled yet. Existing creation details are shown if available.</p>}
      {result?.available && !result.entries.length && <p>No recorded actions for this event.</p>}
      {result?.entries.length > 0 && <ol>
        {result.entries.map(entry => {
          const date = entry.at ? new Date(entry.at) : null;
          return <li key={entry.id} data-action={entry.action}>
            <strong>{EVENT_HISTORY_ACTIONS[entry.action]}</strong>
            {entry.fromStatus && entry.toStatus && <small>{labelForStatus(entry.fromStatus)} → {labelForStatus(entry.toStatus)}</small>}
            <span><EventIcon name="user"/>{entry.actor || "User not recorded"}</span>
            {date && Number.isFinite(date.valueOf()) && <time dateTime={entry.at}>{dateTime.format(date)}</time>}
          </li>;
        })}
      </ol>}
      {result?.truncated && <p>Showing the latest 100 entries.</p>}
    </div>
  </dialog>;
}
