"use client";

import { useEffect, useRef, useState } from "react";
import EventIcon from "./EventIcon";
import { STAFFING_ROLES, STAFFING_ATTENDANCE, staffingCoverage } from "../../lib/event-staffing.mjs";

import { inviteDate, inviteTime } from "../../lib/event-staffing-invite.mjs";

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
  const [invitation, setInvitation] = useState(null);
  const [inviteError, setInviteError] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef(null);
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
  const summaries = new Map((data?.invitations || []).map(item => [item.assignment_id, item]));
  const watchReplies = list.some(item => item.response === "pending" && summaries.has(item.id));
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

  useEffect(() => {
    if (!watchReplies || assign || busy || invitation || needed !== null) return undefined;
    const check = () => { if (!document.hidden) refresh(n => n + 1); };
    const timer = setInterval(check, 30000);
    window.addEventListener("focus", check);
    return () => { clearInterval(timer); window.removeEventListener("focus", check); };
  }, [watchReplies, assign, busy, invitation, needed]);

  useEffect(() => {
    if (invitation && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [invitation]);

  function closeInvite() {
    if (busy) return;
    dialog.current?.close();
    setInvitation(null);
    setInviteError("");
  }

  async function invite(item, send = false) {
    if (!editable || busy) return;
    setBusy(true); setSaveError(""); setInviteError(""); setNotice("");
    try {
      const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: send ? "invite-send" : "invite-review", day,
          payload: { assignmentId: item.id, ...(send ? { expectedEmail: item.email } : {}) } }) });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body.error || "Could not process this invitation.");
      if (send) {
        dialog.current?.close();
        setInvitation(null);
        setNotice(body.deliveryRecorded ? "Invitation sent." : "Email submitted. The status could not be recorded; avoid resending immediately.");
        refresh(n => n + 1);
      } else setInvitation({ ...body.review, id: item.id, resend: summaries.has(item.id) });
    } catch (err) {
      (send ? setInviteError : setSaveError)(err.message || "Could not process this invitation.");
    } finally { setBusy(false); }
  }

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
    {notice ? <p className="event-staffing-note" role="status">{notice}</p> : null}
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
        {watchReplies ? <button type="button" className="event-staffing-refresh" disabled={busy} onClick={() => refresh(n => n + 1)}>Refresh responses</button> : null}
        {!list.some(item => item.role === role) ? <p className="event-staffing-empty">No assignments for this role and day.</p> : null}
        {list.filter(item => item.role === role).map(item => {
          const inviteState = summaries.get(item.id);
          return (
          <article key={item.id} className="event-staffing-person">
            <div className="event-staffing-person-title"><div><strong>{item.member_name}</strong><small>{item.starts_at.slice(0,5)}–{item.ends_at.slice(0,5)}{item.station ? ` · ${item.station}` : ""}</small></div>
              <span className={`event-staffing-state is-${item.response}`}>{labels[item.response]}</span></div>
            {editable && item.response === "pending" && day >= nowDay() ? <div className="event-staffing-invite-action">
              {inviteState ? <small>{Date.parse(inviteState.expires_at) <= Date.now() ? "Previous invite expired" : ({ sent: "Invitation sent", unconfirmed: "Delivery not confirmed", sending: "Delivery not yet confirmed" })[inviteState.delivery]}</small> : null}
              <button type="button" className="event-staffing-primary" disabled={busy} onClick={() => invite(item)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>
                {inviteState ? "Resend invite" : "Invite by Email"}
              </button>
            </div> : null}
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
        ); })}
      </div>
    </> : null}
    {invitation ? <dialog ref={dialog} className="event-staffing-invite-dialog" aria-labelledby="event-staffing-invite-title"
      onKeyDown={e => { if (e.key === "Escape") e.stopPropagation(); }}
      onCancel={e => { e.preventDefault(); closeInvite(); }}>
      <h3 id="event-staffing-invite-title">Send Invitation</h3>
      <p>Check the recipient and shift before sending.</p>
      <div className="event-staffing-invite-details">
        <strong>{invitation.name}</strong>
        <span><b>To:</b> {invitation.email}</span>
        <span>{invitation.event}{invitation.station ? ` · ${invitation.station}` : ""}</span>
        <span>{inviteDate(invitation.day)} · {inviteTime(invitation.start)} to {inviteTime(invitation.end)} (Cairo)</span>
      </div>
      {invitation.resend ? <p>A new email replaces the previous link.</p> : null}
      {inviteError ? <div className="event-staffing-error" role="alert">{inviteError}</div> : null}
      <div className="event-staffing-invite-buttons">
        <button type="button" autoFocus disabled={busy} onClick={closeInvite}>Cancel</button>
        <button type="button" className="event-staffing-primary" disabled={busy} onClick={() => invite(invitation, true)}>{busy ? "Sending…" : "Send Invite"}</button>
      </div>
    </dialog> : null}
  </section>;
}
