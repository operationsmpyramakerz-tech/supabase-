"use client";

import { useRef, useState } from "react";
import EventIcon from "./EventIcon";
import { calendarDate, daysInCalendarMonth, CALENDAR_FIRST_YEAR, CALENDAR_LAST_YEAR } from "../../lib/event-calendar-dates.mjs";

const MONTHS = Array.from({ length: 12 }, (_, month) =>
  new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2020, month, 1))));

export default function EventDateJump({ selectedDate, onJump }) {
  const dialog = useRef(null);
  const trigger = useRef(null);
  const [year, setYear] = useState("");
  const [month, setMonth] = useState(1);
  const [day, setDay] = useState(1);
  const maxDay = daysInCalendarMonth(Number(year), month);
  const safeDay = Math.min(day, maxDay || 31);
  const target = calendarDate(Number(year), month, safeDay);

  function open() {
    setYear(String(selectedDate.getFullYear()));
    setMonth(selectedDate.getMonth() + 1);
    setDay(selectedDate.getDate());
    if (!dialog.current.open) dialog.current.showModal();
  }

  return <>
    <button ref={trigger} type="button" className="event-month-control" aria-label="Go to date"
      title="Go to date" aria-haspopup="dialog" aria-controls="event-date-jump" onClick={open}>
      <svg className="event-month-agenda-art" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
        <rect x="2.5" y="2.5" width="19" height="19" rx="4" fill="#fffafa" stroke="#a9a3aa" />
        <path d="M3 7V6.5A3.5 3.5 0 0 1 6.5 3h11A3.5 3.5 0 0 1 21 6.5V9H3Z" fill="#ed4945" />
        <path d="M7 5h10" stroke="#ffb0aa" strokeWidth="1" strokeLinecap="round" />
        <path d="M7 12h.1m3.2 0h.1m3.2 0h.1m3.2 0h.1M7 15.5h.1m3.2 0h.1m3.2 0h.1M7 19h.1m3.2 0h.1m3.2 0h.1m3.2 0h.1" stroke="#7c818c" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="17" cy="15.5" r=".95" fill="#ed4945" />
      </svg>
    </button>
    <dialog ref={dialog} id="event-date-jump" className="event-date-jump" aria-labelledby="event-date-jump-title"
      onClose={() => trigger.current?.focus({ preventScroll: true })}>
      <form onSubmit={event => {
        event.preventDefault();
        if (!target) return;
        onJump(target);
        dialog.current.close();
      }}>
        <div className="event-date-jump-head">
          <span className="event-date-jump-icon"><EventIcon name="calendar" /></span>
          <h2 id="event-date-jump-title">Go to date</h2>
          <button type="button" className="event-month-control" aria-label="Close date picker" onClick={() => dialog.current.close()}>
            <EventIcon name="x" />
          </button>
        </div>
        <div className="event-date-jump-fields">
          <label>Day<select autoFocus value={safeDay} onChange={e => setDay(Number(e.target.value))}>
            {Array.from({ length: maxDay || 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
          </select></label>
          <label>Month<select value={month} onChange={e => setMonth(Number(e.target.value))}>
            {MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
          </select></label>
          <label>Year<input required inputMode="numeric" type="text" maxLength={4}
            aria-invalid={year.length === 4 && !maxDay ? true : undefined}
            value={year} onChange={e => setYear(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))} /></label>
        </div>
        {year.length === 4 && !maxDay ? <p className="event-date-jump-error" role="status">Enter a year between {CALENDAR_FIRST_YEAR} and {CALENDAR_LAST_YEAR}.</p> : null}
        <div className="event-date-jump-actions">
          <button type="button" onClick={() => dialog.current.close()}>Cancel</button>
          <button type="submit" disabled={!target}>Go to date</button>
        </div>
      </form>
    </dialog>
  </>;
}
