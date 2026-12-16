"use client";

import { useEffect, useState } from "react";
import { STAFFING_ROLES } from "../../lib/event-staffing.mjs";
import { summarizeCoverage } from "../../lib/event-staffing-shifts.mjs";
import EventIcon from "./EventIcon";

const roleLabels = new Map(STAFFING_ROLES.map(role => [role.id, role.label]));

export function useStationCoverage({ enabled, eventId, day }) {
  const [state, setState] = useState(null);
  const [version, setVersion] = useState(0);
  const key = JSON.stringify([eventId, day, version]);
  useEffect(() => {
    if (!enabled || !day) return;
    const controller = new AbortController();
    fetch(`/next/api/events/${encodeURIComponent(eventId)}/staffing?day=${encodeURIComponent(day)}&coverage=1`,
      { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.error || "Could not load staffing coverage.");
        if (!controller.signal.aborted) setState({ key, data: result });
      })
      .catch(error => { if (!controller.signal.aborted) setState({ key, error: error.message || "Could not load staffing coverage." }); });
    return () => controller.abort();
  }, [enabled, eventId, day, key]);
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
        ? <button type="button" aria-label={`Edit ${roleLabels.get(slot.role)} target for ${slot.station || "General Team"} at ${slot.start}`}
            onClick={() => onEdit({ ...slot, day })}>{roleLabels.get(slot.role)} <EventIcon name="edit-3" /></button>
        : <span>{roleLabels.get(slot.role)}</span>}
      <span><strong>{slot.confirmed} / {slot.required}</strong> confirmed</span>
      <span className={slot.missing ? "is-missing" : "is-covered"}>{slot.missing ? `${slot.missing} missing` : "Covered"}</span>
    </li>)}</ul>
  </section>)}</div>;
}

export function EventReadiness({ coverage, from, to, day, onDay, onStations }) {
  const totals = summarizeCoverage(coverage.data?.slots || []);
  return <div className="event-readiness">
    <CoverageDay {...{ from, to, day, onDay }} />
    <CoverageFeedback coverage={coverage} />
    {coverage.data?.ready && <>
      <p>{totals.required ? <><strong>{totals.covered} / {totals.required}</strong> positions covered · <strong>{totals.missing} missing</strong></> : "No staffing targets for this day."}</p>
      <small>Only confirmed members count. This doesn’t change the event status.</small>
    </>}
    <button type="button" onClick={onStations}>View Stations</button>
  </div>;
}
