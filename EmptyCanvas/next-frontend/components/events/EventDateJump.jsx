"use client";

import { useRef, useState } from "react";
import EventIcon from "./EventIcon";
import { calendarFrameForDay, dateKey, monthlyPickerDays, sameDay, shiftCalendarMonth } from "../../lib/event-calendar-dates.mjs";
import { eventConfirmationLabel } from "../../lib/event-confirmation.mjs";

const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function EventDateJump({ selectedDate, today, events, onJump }) {
  const dialog = useRef(null);
  const trigger = useRef(null);
  const [month, setMonth] = useState(selectedDate);
  const previous = shiftCalendarMonth(month, -1);
  const next = shiftCalendarMonth(month, 1);

  function open() {
    setMonth(selectedDate);
    if (!dialog.current.open) dialog.current.showModal();
  }

  return <>
    <button ref={trigger} type="button" className="event-month-control" aria-label="Open monthly agenda"
      title="Open monthly agenda" aria-haspopup="dialog" aria-controls="event-date-jump" onClick={open}>
      <svg className="event-month-agenda-art" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
        <rect x="2.5" y="2.5" width="19" height="19" rx="4" fill="#fffafa" stroke="#a9a3aa" />
        <path d="M3 7V6.5A3.5 3.5 0 0 1 6.5 3h11A3.5 3.5 0 0 1 21 6.5V9H3Z" fill="#ed4945" />
        <path d="M7 5h10" stroke="#ffb0aa" strokeWidth="1" strokeLinecap="round" />
        <path d="M7 12h.1m3.2 0h.1m3.2 0h.1m3.2 0h.1M7 15.5h.1m3.2 0h.1m3.2 0h.1M7 19h.1m3.2 0h.1m3.2 0h.1m3.2 0h.1" stroke="#7c818c" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="17" cy="15.5" r=".95" fill="#ed4945" />
      </svg>
    </button>
    <dialog ref={dialog} id="event-date-jump" className="event-month-sheet" aria-labelledby="event-date-jump-title"
      onClick={event => { if (event.target === event.currentTarget) dialog.current.close(); }}
      onClose={() => trigger.current?.focus({ preventScroll: true })}>
      <div className="event-month-sheet-content">
        <div className="event-month-sheet-handle">
          <button type="button" className="event-month-sheet-grip" aria-label="Close monthly agenda" onClick={() => dialog.current.close()} />
        </div>
        <header className="event-month-sheet-heading">
          <button type="button" className="event-month-sheet-arrow" aria-label="Previous month" disabled={!previous}
            onClick={() => setMonth(previous)}><EventIcon name="chevron-left" /></button>
          <h2 id="event-date-jump-title" aria-live="polite">{monthFormat.format(month)}</h2>
          <button type="button" className="event-month-sheet-arrow" aria-label="Next month" disabled={!next}
            onClick={() => setMonth(next)}><EventIcon name="chevron-right" /></button>
        </header>
        <div className="event-month-sheet-grid">
          {weekdays.map(day => <span className="event-month-sheet-weekday" key={day} aria-hidden="true">{day}</span>)}
          {monthlyPickerDays(month).map((day, i) => {
            if (!day) return <span key={`gap-${i}`} aria-hidden="true" />;
            const { frame, states } = calendarFrameForDay(events, day);
            return <button type="button" key={dateKey(day)} className="event-month-sheet-day"
              aria-pressed={sameDay(day, selectedDate)} aria-current={sameDay(day, today) ? "date" : undefined}
              aria-label={dayFormat.format(day) + (states.length ? `, ${states.map(eventConfirmationLabel).join(", ")}` : "")}
              onClick={() => { onJump(day); dialog.current.close(); }}>
              <span className="event-month-number" data-event-frame={frame}>{day.getDate()}</span>
            </button>;
          })}
        </div>
      </div>
    </dialog>
  </>;
}
