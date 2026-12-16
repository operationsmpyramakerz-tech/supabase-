"use client";

import { useEffect, useState } from "react";
import { STAFFING_ROLES } from "../../lib/event-staffing.mjs";
import { eventStaffingReadiness } from "../../lib/event-staffing-readiness.mjs";
import EventIcon from "./EventIcon";

const roleLabels = new Map(STAFFING_ROLES.map(role => [role.id, role.label]));

export function useStationCoverage({ enabled, eventId, day, wholeEvent = false }) {
  const [state, setState] = useState(null);
  const [version, setVersion] = useState(0);
  const query = wholeEvent ? "coverage=event" : day ? `day=${encodeURIComponent(day)}&coverage=1` : "";
  const key = JSON.stringify([eventId, query, version]);
  useEffect(() => {
    if (!enabled || !query) return;
    const controller = new AbortController();
    fetch(`/next/api/events/${encodeURIComponent(eventId)}/staffing?${query}`,
      { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.error || "Could not load staffing coverage.");
        if (!controller.signal.aborted) setState({ key, data: result });
      })
      .catch(error => { if (!controller.signal.aborted) setState({ key, error: error.message || "Could not load staffing coverage." }); });
    return () => controller.abort();
  }, [enabled, eventId, query, key]);
  return { ...(state?.key === key ? state : {}), refresh: () => setVersion(value => value + 1) };
}

export function CoverageDay({ from, to, day, onDay }) {
  if (!from) return null;
  return from !== to ? <label className="event-station-day">Event day
    <input type="date" value={day} min={from} max={to} onChange={event => {
      const value = event.target.value;
      if (value && value >= from && value <= to) onDay(value);
    }} />
  </label> : <p className="event-station-coverage-note">Event day · <time dateTime={day}>{day}</time></p>;
}

export function CoverageFeedback({ coverage }) {
  if (coverage.error) return <p className="event-station-coverage-note" role="alert">{coverage.error} <button type="button" onClick={coverage.refresh}>Retry</button></p>;
  if (!coverage.data) return <p className="event-station-coverage-note" role="status">Loading staffing…</p>;
  if (!coverage.data.ready) return <p className="event-station-coverage-note">Shift coverage is not set up yet.</p>;
  return null;
}

export function StationShifts({ group, day, canEdit, onEdit }) {
  if (!group?.shifts.length) return <p className="event-station-coverage-note">No staffing targets for this day.</p>;
  return <div className="event-station-shifts">{group.shifts.map(shift => <section className="event-station-shift" key={shift.key}>
    <h5><EventIcon name="clock" />{shift.start || "—"} – {shift.end || "—"} <small>Cairo time</small></h5>
    <ul>{shift.roles.map(slot => <li key={slot.role}>
      {canEdit
        ? <button type="button" aria-label={`Edit ${roleLabels.get(slot.role)} target for ${slot.station || "General Team"} at ${slot.start}${slot.agendaSlotId ? " in Agenda" : ""}`}
            onClick={() => onEdit({ ...slot, day })}>{roleLabels.get(slot.role)} <EventIcon name="edit-3" /></button>
        : <span>{roleLabels.get(slot.role)}</span>}
      <span><strong>{slot.confirmed} / {slot.required}</strong> confirmed</span>
      <span className={slot.missing ? "is-missing" : "is-covered"}>{slot.missing ? `${slot.missing} missing` : "Covered"}</span>
    </li>)}</ul>
  </section>)}</div>;
}

const dayFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const formatDay = day => dayFormatter.format(new Date(`${day}T00:00:00Z`));

export function EventReadiness({ coverage, day, onStations }) {
  const summary = coverage.data?.ready ? eventStaffingReadiness(coverage.data) : null;
  const unplanned = summary ? summary.dayCount - summary.plannedDays : 0;
  return <div className="event-readiness event-readiness--whole">
    <CoverageFeedback coverage={coverage} />
    {summary && <>
      <div className="event-readiness-metrics">
        <div><strong>{summary.covered} / {summary.required}</strong><small>Positions covered</small></div>
        <div className={summary.missing ? "is-missing" : ""}><strong>{summary.missing}</strong><small>Positions missing</small></div>
        <div><strong>{summary.plannedDays} / {summary.dayCount}</strong><small>Days with targets</small></div>
      </div>
      {unplanned > 0 && <p className="event-readiness-warning">{unplanned === 1 ? "1 day has" : `${unplanned} days have`} no staffing targets yet. Those days aren’t counted as covered.</p>}
      <div className="event-readiness-days">
        {summary.timeline.map(entry => entry.unplanned
          ? <article className="event-readiness-day" key={entry.from}>
            <div className="event-readiness-day-heading">
              <strong><time dateTime={entry.from}>{formatDay(entry.from)}</time>{entry.count > 1 && <> to <time dateTime={entry.to}>{formatDay(entry.to)}</time></>}</strong>
              <span className="event-readiness-badge">Not planned</span>
            </div>
            <button type="button" onClick={() => onStations(entry.from)} aria-label={`Open Stations for ${formatDay(entry.from)}`}>Open Stations</button>
          </article>
          : <article className="event-readiness-day" key={entry.day}>
            <div className="event-readiness-day-heading">
              <strong><time dateTime={entry.day}>{formatDay(entry.day)}</time></strong>
              <span className={`event-readiness-badge ${entry.missing ? "is-missing" : "is-covered"}`}>{entry.missing ? `${entry.missing} missing` : "Targets covered"}</span>
            </div>
            {entry.missing > 0 && <ul className="event-readiness-shortages" aria-label="Staffing shortages">
              {entry.stations.filter(station => station.missing).map(station => <li key={station.key}>
                <strong>{station.name || "General Team"}</strong>
                <span>{station.roles.filter(role => role.missing).map(role => `${roleLabels.get(role.role) || role.role}: ${role.missing} missing`).join(" · ")}</span>
              </li>)}
            </ul>}
            <button type="button" onClick={() => onStations(entry.day)} aria-label={`Open Stations for ${formatDay(entry.day)}`}>Open Stations</button>
          </article>)}
      </div>
      <small>Only confirmed members count. Staffing coverage is separate from event confirmation.</small>
      <button type="button" onClick={coverage.refresh}>Refresh coverage</button>
    </>}
    {!summary && !coverage.error && coverage.data?.ready && <p>No valid event dates for this summary.</p>}
    {!summary && day && <button type="button" onClick={() => onStations(day)}>View Stations</button>}
  </div>;
}
