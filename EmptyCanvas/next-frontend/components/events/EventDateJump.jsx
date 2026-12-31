"use client";

import { useRef, useState } from "react";
import EventIcon from "./EventIcon";
import { calendarFrameForDay, dateKey, monthlyPickerDays, sameDay, shiftCalendarMonth, CALENDAR_FIRST_YEAR, CALENDAR_LAST_YEAR } from "../../lib/event-calendar-dates.mjs";
import { eventConfirmationLabel } from "../../lib/event-confirmation.mjs";

const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const shortMonthFormat = new Intl.DateTimeFormat("en-GB", { month: "short" });
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function EventDateJump({ selectedDate, today, events, onJump }) {
  const dialog = useRef(null);
  const trigger = useRef(null);
  const [month, setMonth] = useState(selectedDate);
  const [view, setView] = useState("month");
  const year = month.getFullYear();
  const yearly = view === "year";
  const previous = yearly ? (year > CALENDAR_FIRST_YEAR ? new Date(year - 1, month.getMonth(), 1) : null) : shiftCalendarMonth(month, -1);
  const next = yearly ? (year < CALENDAR_LAST_YEAR ? new Date(year + 1, month.getMonth(), 1) : null) : shiftCalendarMonth(month, 1);

  function open() {
    setMonth(selectedDate);
    setView("month");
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
          <button type="button" className="event-month-sheet-arrow" aria-label={yearly ? "Previous year" : "Previous month"} disabled={!previous}
            onClick={() => setMonth(previous)}><EventIcon name="chevron-left" /></button>
          <h2 id="event-date-jump-title" aria-live="polite">
            <button type="button" className="event-month-view-toggle" aria-label={yearly ? "Return to monthly view" : "Show year view"}
              onClick={() => setView(yearly ? "month" : "year")}>
              {yearly ? year : monthFormat.format(month)}
            </button>
          </h2>
          <button type="button" className="event-month-sheet-arrow" aria-label={yearly ? "Next year" : "Next month"} disabled={!next}
            onClick={() => setMonth(next)}><EventIcon name="chevron-right" /></button>
        </header>
        {yearly ? <div className="event-year-grid" key="year" aria-label={`Months of ${year}`}>
          {Array.from({ length: 12 }, (_, index) => {
            const target = new Date(year, index, 1);
            const cells = monthlyPickerDays(target);
            return <button type="button" key={index} className="event-year-month"
              aria-label={monthFormat.format(target)}
              data-visible-month={month.getMonth() === index ? "true" : undefined}
              onClick={() => { setMonth(target); setView("month"); }}>
              <span className="event-year-month-name">{shortMonthFormat.format(target)}</span>
              <span className="event-year-month-dots" aria-hidden="true">
                {Array.from({ length: 42 }, (_, i) => {
                  const day = cells[i];
                  const frame = day && calendarFrameForDay(events, day).frame;
                  return <span key={i} className="event-year-dot" data-day={day ? "true" : undefined}
                    data-today={day && sameDay(day, today) ? "true" : undefined}
                    data-event={frame ? "true" : undefined} />;
                })}
              </span>
            </button>;
          })}
        </div> : <div className="event-month-sheet-grid event-month-grid-enter" key="month">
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
        </div>}
      </div>
    </dialog>
  </>;
}
