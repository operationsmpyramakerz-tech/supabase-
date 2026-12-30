"use client";

import { useState } from "react";
import EventStaffingSheet from "./EventStaffingSheet";
import EventIcon from "./EventIcon";
import { eventClock24, eventClockParts, formatEventClock } from "../../lib/event-time-display.cjs";

const pad = n => String(n).padStart(2, "0");
const marks = Array.from({length:12}, (_, i) => i);
const defaults = () => ({hour:"12", minute:"00", period:"AM"});

export default function EventAgendaTimePicker({ label, value, disabled, onChange }) {
  const [draft, setDraft] = useState(null);
  const [part, setPart] = useState("hour");
  const clock = eventClockParts(value);
  function open() {
    setDraft(clock || defaults());
    setPart("hour");
  }
  function update(key, val) {
    setDraft(prev => ({...prev, [key]:val}));
  }
  function choose(i) {
    if (part === "hour") {
      update("hour", String(i || 12));
      setPart("minute");
    } else update("minute", pad(i * 5));
  }
  function stepMinute(delta) {
    setDraft(prev => ({...prev, minute:pad((Number(prev.minute) + delta + 60) % 60)}));
  }
  const angle = draft ? part === "hour" ? Number(draft.hour) * 30 : Number(draft.minute) * 6 : 0;
  return <>
    <button type="button" className="event-agenda-clock-trigger" aria-label={label + " time: " + (clock ? formatEventClock(value) : "not set")} aria-haspopup="dialog" disabled={disabled} onClick={open}>
      <span className="event-agenda-clock-trigger-icon"><EventIcon name="clock"/></span>
      <span className="event-agenda-clock-trigger-copy"><small>{label}</small><strong>{clock ? clock.hour + ":" + clock.minute : "HH:MM"}</strong></span>
      <span className="event-agenda-clock-trigger-period">{clock ? clock.period : "—"}</span>
      <EventIcon name="chevron-right"/>
    </button>
    {draft && <EventStaffingSheet title={label + " time"} icon="clock" closeLabel={"Close " + label.toLowerCase() + " time picker"} busy={disabled} onClose={() => setDraft(null)}>
      <div className="event-agenda-clock-picker">
        <div className="event-agenda-clock-display">
          <div className="event-agenda-clock-digits" role="group" aria-label="Time part">
            <button type="button" aria-label="Choose hours" aria-pressed={part==="hour"} onClick={() => setPart("hour")}>{pad(draft.hour)}</button>
            <span aria-hidden="true">:</span>
            <button type="button" aria-label="Choose minutes" aria-pressed={part==="minute"} onClick={() => setPart("minute")}>{draft.minute}</button>
          </div>
          <div className="event-agenda-clock-meridiem" role="group" aria-label="AM or PM">
            {["AM","PM"].map(period => <button key={period} type="button" aria-pressed={draft.period===period} onClick={() => update("period",period)}>{period}</button>)}
          </div>
        </div>
        <div className="event-agenda-clock-dial" role="group" aria-label={part==="hour" ? "Hours" : "Minutes"}>
          <div className="event-agenda-clock-hand" aria-hidden="true" style={{transform:`rotate(${angle}deg)`}}><span/></div>
          <span className="event-agenda-clock-hub" aria-hidden="true"/>
          {marks.map(i => {
            const rad=i*Math.PI/6;
            const mark=part==="hour" ? String(i || 12) : pad(i*5);
            const chosen=draft[part]===mark;
            return <button key={i} type="button" className="event-agenda-clock-mark" aria-label={part==="hour" ? mark+" hours" : mark+" minutes"} aria-pressed={chosen}
              style={{left:`${50+39*Math.sin(rad)}%`,top:`${50-39*Math.cos(rad)}%`}} onClick={() => choose(i)}>{mark}</button>;
          })}
        </div>
        {part==="minute" && <div className="event-agenda-clock-fine" role="group" aria-label="Adjust exact minute">
          <button type="button" aria-label="Subtract one minute" onClick={() => stepMinute(-1)}>−</button>
          <strong aria-live="polite">{draft.minute} min</strong>
          <button type="button" aria-label="Add one minute" onClick={() => stepMinute(1)}>+</button>
        </div>}
        <div className="event-agenda-clock-actions">
          <button type="button" onClick={() => setDraft(null)}>Cancel</button>
          <button type="button" className="event-agenda-sheet-primary" onClick={() => {
            const next=eventClock24(draft.hour,draft.minute,draft.period);
            if(!next || disabled) return;
            onChange(next);
            setDraft(null);
          }}>Done</button>
        </div>
      </div>
    </EventStaffingSheet>}
  </>;
}
