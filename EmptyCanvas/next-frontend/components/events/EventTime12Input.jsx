"use client";

import { useEffect, useRef, useState } from "react";
import { eventClock24, eventClockParts } from "../../lib/event-time-display.cjs";

const hours = Array.from({ length: 12 }, (_, i) => String(i + 1));
const minutes = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));
const empty = () => ({ hour: "", minute: "00", period: "AM" });
const parts = value => eventClockParts(value) || empty();

// Separate controls make AM/PM explicit on every phone, regardless of OS clock settings.
export function EventTime12Input({ value = "", onChange, label = "Time", required = false, disabled = false }) {
  const [draft, setDraft] = useState(() => parts(value));
  const lastEmitted = useRef(value);
  useEffect(() => {
    if (value !== lastEmitted.current) {
      lastEmitted.current = value;
      setDraft(parts(value));
    }
  }, [value]);
  function update(key, nextValue) {
    const next = {...draft, [key]:nextValue};
    const raw = eventClock24(next.hour, next.minute, next.period);
    setDraft(next);
    lastEmitted.current = raw;
    onChange(raw);
  }
  return <div className="event-clock12" role="group" aria-label={label}>
    <select aria-label={`${label} hour`} required={required} disabled={disabled} value={draft.hour} onChange={e=>update("hour",e.target.value)}>
      <option value="">HH</option>{hours.map(h=><option key={h} value={h}>{h}</option>)}
    </select>
    <select aria-label={`${label} minute`} disabled={disabled} value={draft.minute} onChange={e=>update("minute",e.target.value)}>
      {minutes.map(m=><option key={m} value={m}>{m}</option>)}
    </select>
    <select aria-label={`${label} AM or PM`} disabled={disabled} value={draft.period} onChange={e=>update("period",e.target.value)}>
      <option value="AM">AM</option><option value="PM">PM</option>
    </select>
  </div>;
}

function split(value) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(String(value ?? ""));
  return {date:match?.[1] || "", clock:match?.[2] || ""};
}
// Emit the same datetime-local string as the previous native input; no API/DST changes.
export function EventDateTime12Input({ value = "", onChange, label, required = false, disabled = false }) {
  const [draft, setDraft] = useState(() => split(value));
  const lastEmitted = useRef(value);
  useEffect(() => {
    if (value !== lastEmitted.current) {
      lastEmitted.current = value;
      setDraft(split(value));
    }
  }, [value]);
  function update(key, val) {
    const next = {...draft, [key]:val};
    const raw = next.date && next.clock ? `${next.date}T${next.clock}` : "";
    setDraft(next);
    lastEmitted.current = raw;
    onChange(raw);
  }
  return <div className="event-datetime12">
    <input type="date" aria-label={`${label} date`} value={draft.date} disabled={disabled} required={required || Boolean(draft.clock)} onChange={e=>update("date",e.target.value)}/>
    <EventTime12Input label={label} value={draft.clock} disabled={disabled} required={required || Boolean(draft.date)} onChange={val=>update("clock",val)}/>
  </div>;
}
