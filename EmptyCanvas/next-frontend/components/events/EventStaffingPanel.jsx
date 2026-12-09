"use client";

import { useEffect, useState } from "react";
import EventIcon from "./EventIcon";
import { STAFFING_ROLES, STAFFING_ATTENDANCE, staffingCoverage } from "../../lib/event-staffing.mjs";

const nowDay = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const labels = { pending: "Awaiting reply", confirmed: "Confirmed", declined: "Declined", present: "Present", late: "Late", absent: "Absent", excused: "Excused" };

export default function EventStaffingPanel({ event }) {
  const from = String(event.eventStartDate || "").slice(0, 10);
  const to = String(event.eventEndDate || from).slice(0, 10);
  const endpoint = `/next/api/events/${encodeURIComponent(event.id)}/staffing`;
  const [day, setDay] = useState(() => nowDay() >= from && nowDay() <= to ? nowDay() : from);
  const [role, setRole] = useState("instructor");
  const [view, setView] = useState(null);
  const [version, refresh] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [busy, setBusy] = useState(false);
  const [needed, setNeeded] = useState(null);
  const [assign, setAssign] = useState(false);
  const [search, setSearch] = useState("");
  const [person, setPerson] = useState("");
  const [place, setPlace] = useState("");
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("16:00");
  const data = view?.day === day ? view.data : null;
  const loadingDirectory = assign && (view?.assign !== true || view?.day !== day);
  const editable = Boolean(data?.editable);
  const list = data?.assignments || [];
  const needFor = key => data?.needs?.find(row => row.role === key)?.needed ?? 0;

  useEffect(() => {
    if (!day || day < from || day > to) return undefined;
    const controller = new AbortController();
    setLoadError("");
    fetch(`${endpoint}?day=${encodeURIComponent(day)}${assign ? "&directory=1" : ""}`, { signal: controller.signal, cache: "no-store" })
      .then(async res => {
        const body = await res.json();
        if (!res.ok || !body.ok) throw new Error(body.error || "Could not load staffing.");
        if (!controller.signal.aborted) setView({ day, data: body, version, assign });
      }).catch(err => { if (!controller.signal.aborted) setLoadError(err.message || "Could not load staffing."); });
    return () => controller.abort();
  }, [endpoint, day, version, assign, from, to]);

  async function save(action, payload) {
    if (!editable || busy) return;
    setBusy(true); setSaveError("");
    try {
      const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, day, payload }) });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body.error || "Could not save staffing.");
      setNeeded(null);
      if (action === "assign") { setAssign(false); resetPerson(); }
      refresh(n => n + 1);
    } catch (err) { setSaveError(err.message || "Could not save staffing."); }
    finally { setBusy(false); }
  }

  function resetPerson() { setSearch(""); setPerson(""); setPlace(""); }
  function changeRole(key) {
    setRole(key); setNeeded(null); setAssign(false); resetPerson(); setSaveError("");
  }
  const needle = search.trim().toLowerCase();
  const candidates = (data?.members || []).filter(member => member.role === role
    && (member.id === person || [member.name, member.station, member.governorate].some(value => String(value ?? "").toLowerCase().includes(needle))));
  const displayed = candidates.slice(0, 50);
  if (person && !displayed.some(m => m.id === person)) {
    const selected = candidates.find(m => m.id === person);
    if (selected) displayed.unshift(selected);
  }
  if (!from) return <p className="event-staffing-empty">Set the event dates before planning staffing.</p>;

  return <section className="event-staffing" aria-label="Event staffing">
    <div className="event-staffing-top">
      <div><h3>Team coverage</h3><p>Only confirmed members count toward the target.</p></div>
      <label>Event day<input type="date" min={from} max={to} value={day} disabled={busy}
        onChange={e => { const value = e.target.value; if (value && value >= from && value <= to) { setDay(value); setNeeded(null); setAssign(false); resetPerson(); setSaveError(""); } }} /></label>
    </div>

    {loadError ? <div className="event-staffing-error" role="alert">{loadError} <button type="button" onClick={() => refresh(n => n + 1)}>Retry</button></div> : null}
    {saveError ? <div className="event-staffing-error" role="alert">{saveError} <button type="button" onClick={() => { setSaveError(""); refresh(n => n + 1); }}>Refresh</button></div> : null}
    {!data && !loadError ? <p className="event-staffing-empty" role="status">Loading staffing…</p> : null}
    {data ? <>
      <div className="event-staffing-roles" role="group" aria-label="Staffing roles">
        {STAFFING_ROLES.map(item => {
          const target = needFor(item.id);
          const counts = staffingCoverage(list, item.id, target);
          return <button type="button" key={item.id} aria-pressed={role === item.id} disabled={busy} onClick={() => changeRole(item.id)}>
            <span>{item.label}</span>
            <strong>{counts.confirmed}<small> / {target}</small></strong>
            <span className={counts.missing ? "is-missing" : ""}>{counts.missing ? `${counts.missing} missing` : target ? "Covered" : "No target"}</span>
          </button>;
        })}
      </div>
      {!editable ? <p className="event-staffing-note">View only</p> : <div className="event-staffing-controls">
        <form onSubmit={e => { e.preventDefault(); save("need", { role, needed: Number(needed ?? needFor(role)) }); }}>
          <label>Required<input aria-label="Required count" type="number" min="0" max="100" required disabled={busy}
            value={needed ?? needFor(role)} onChange={e => setNeeded(e.target.value)} /></label>
          <button type="submit" disabled={busy || needed === null || needed === ""}>Save target</button>
        </form>
        <button type="button" className="event-staffing-primary" disabled={busy} aria-expanded={assign} onClick={() => { setAssign(v => !v); resetPerson(); }}>
          <EventIcon name="plus-circle" /> {assign ? "Close form" : "Assign member"}
        </button>
      </div>}
      {editable && assign ? <form className="event-staffing-assign" onSubmit={e => { e.preventDefault(); save("assign", { role, memberId: person, station: place, start, end }); }}>
        {loadingDirectory ? <span role="status">Loading active members…</span> : null}
        <label>Search directory<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Name, governorate, station" /></label>
        <label>Member<select value={person} required disabled={loadingDirectory || busy} onChange={e => { const id = e.target.value; setPerson(id); setPlace(displayed.find(m => m.id === id)?.station || ""); }}>
          <option value="">Select an active member</option>{displayed.map(m => <option key={m.id} value={m.id}>{m.name}{m.governorate ? ` · ${m.governorate}` : ""}</option>)}
        </select></label>
        {candidates.length > 50 ? <small>Showing 50 matches. Search to narrow the list.</small> : null}
        <label>{role === "instructor" ? "Station" : "Location / duty"}<input value={place} onChange={e => setPlace(e.target.value)} required={role === "instructor"} maxLength={140} /></label>
        <div className="event-staffing-time"><label>From<input type="time" value={start} onChange={e => setStart(e.target.value)} required /></label>
          <label>To<input type="time" value={end} onChange={e => setEnd(e.target.value)} required /></label></div>
        <button type="submit" className="event-staffing-primary" disabled={busy || !person || !start || !end || end <= start}>Save assignment</button>
      </form> : null}
      <div className="event-staffing-rows">
        {!list.some(item => item.role === role) ? <p className="event-staffing-empty">No assignments for this role and day.</p> : null}
        {list.filter(item => item.role === role).map(item => (
          <article key={item.id} className="event-staffing-person">
            <div className="event-staffing-person-title"><div><strong>{item.member_name}</strong><small>{item.starts_at.slice(0,5)}–{item.ends_at.slice(0,5)}{item.station ? ` · ${item.station}` : ""}</small></div>
              <span className={`event-staffing-state is-${item.response}`}>{labels[item.response]}</span></div>
            <div className="event-staffing-person-actions">
              {editable && item.response === "pending" ? <button type="button" disabled={busy} onClick={() => save("response", { assignmentId: item.id, value: "confirmed", expectedResponse: item.response })}>Confirm</button> : null}
              {editable && item.response !== "declined" && !item.attendance ? <button type="button" disabled={busy} onClick={() => save("response", { assignmentId: item.id, value: "declined", expectedResponse: item.response })}>Mark declined</button> : null}
              {editable && item.response === "confirmed" && day <= nowDay() ? <label className="event-staffing-attendance">Attendance
                <select aria-label={`Attendance for ${item.member_name}`} value={item.attendance || ""} disabled={busy}
                  onChange={e => save("attendance", { assignmentId: item.id, value: e.target.value, expectedResponse: item.response, expectedAttendance: item.attendance })}>
                  <option value="" disabled>Not recorded</option>{STAFFING_ATTENDANCE.map(status => <option value={status} key={status}>{labels[status]}</option>)}
                </select></label> : item.attendance ? <span>{labels[item.attendance]}</span> : null}
            </div>
          </article>
        ))}
      </div>
    </> : null}
  </section>;
}
