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
      <EventIcon name="calendar" />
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
