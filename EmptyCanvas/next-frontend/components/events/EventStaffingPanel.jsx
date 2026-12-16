"use client";

import { useEffect, useRef, useState } from "react";
import EventIcon from "./EventIcon";
import EventTeamPublishReview from "./EventTeamPublishReview";
import { STAFFING_ROLES, STAFFING_ATTENDANCE, staffingCoverage } from "../../lib/event-staffing.mjs";

import { coverageShifts } from "../../lib/event-staffing-shifts.mjs";
import { inviteDate, inviteTime } from "../../lib/event-staffing-invite.mjs";

const nowDay = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const labels = { pending: "Awaiting reply", confirmed: "Confirmed", declined: "Declined", present: "Present", late: "Late", absent: "Absent", excused: "Excused" };

export default function EventStaffingPanel({ event, initialDay = "", initialTarget = null, onAgenda, onSaved }) {
  const from = String(event.eventStartDate || "").slice(0, 10);
  const to = String(event.eventEndDate || from).slice(0, 10);
  const endpoint = `/next/api/events/${encodeURIComponent(event.id)}/staffing`;
  const [day, setDay] = useState(() => initialDay && initialDay >= from && initialDay <= to ? initialDay : nowDay() >= from && nowDay() <= to ? nowDay() : from);
  const [role, setRole] = useState(initialTarget?.role || "instructor");
  const [view, setView] = useState(null);
  const [version, refresh] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState(null);
  const [inviteError, setInviteError] = useState("");
  const [notice, setNotice] = useState("");
  const [publishReviewOpen, setPublishReviewOpen] = useState(false);
  const dialog = useRef(null);
  const [needed, setNeeded] = useState(null);
  const [assign, setAssign] = useState(false);
  const [assignmentMode, setAssignmentMode] = useState(null);
  const [target, setTarget] = useState(null);
  const editForm = useRef(null);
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
  const shiftReady = data?.shifts?.ready === true;
  const slots = coverageShifts(data?.shifts?.targets, list, role);
  const replaced = new Set(data?.shifts?.replacements || []);
  const needFor = key => data?.needs?.find(row => row.role === key)?.needed ?? 0;

  const preselectedTarget = useRef(initialTarget);
  useEffect(() => {
    const slot = preselectedTarget.current;
    if (!data || !slot) return;
    preselectedTarget.current = null;
    if (day !== slot.day || role !== slot.role || !editable || !shiftReady) return;
    const current = coverageShifts(data.shifts.targets, [], role).find(row => row.key === slot.key && row.required > 0);
    if (!current) {
      setNotice("This shift target changed. Choose the current target below.");
      return;
    }
    setTarget({ locked: true, station: current.station, start: current.start, end: current.end, needed: current.required });
    requestAnimationFrame(() => editForm.current?.scrollIntoView({ block: "nearest" }));
  }, [data, day, role, editable, shiftReady]);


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
    if (!watchReplies || assign || busy || invitation || target || publishReviewOpen || needed !== null) return undefined;
    const check = () => { if (!document.hidden) refresh(n => n + 1); };
    const timer = setInterval(check, 30000);
    window.addEventListener("focus", check);
    return () => { clearInterval(timer); window.removeEventListener("focus", check); };
  }, [watchReplies, assign, busy, invitation, target, publishReviewOpen, needed]);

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
      onSaved?.();
      if (action === "assign" || action === "shift-replace") closeAssign();
      if (action === "shift-target") setTarget(null);
      refresh(n => n + 1);
    } catch (err) { setSaveError(err.message || "Could not save staffing."); }
    finally { setBusy(false); }
  }

  function closePublication(published = false, message = "") {
    setPublishReviewOpen(false);
    if (published) {
      setView(current => current?.day === day && current.data?.portal ? {
        ...current, data: { ...current.data, portal: { ...current.data.portal, published: true } },
      } : current);
      setNotice(message);
      onSaved?.();
      refresh(n => n + 1);
    }
  }

  function closeAssign() { setAssign(false); setAssignmentMode(null); setSearch(""); setPerson(""); setPlace(""); }
  function scrollToForm() { requestAnimationFrame(() => editForm.current?.scrollIntoView({ block: "nearest" })); }
  function openAssign(slot = null, declined = null) {
    setTarget(null); setSearch(""); setPerson(""); setSaveError("");
    setAssignmentMode(slot ? { ...slot, declined } : null);
    setPlace(slot?.station || ""); setStart(slot?.start || "09:00"); setEnd(slot?.end || "16:00");
    setAssign(true); scrollToForm();
  }
  function openTarget(slot = null) {
    closeAssign(); setSaveError("");
    setTarget({ locked: Boolean(slot), station: slot?.station || "", start: slot?.start || "09:00",
      end: slot?.end || "13:00", needed: slot?.required || 1 });
    scrollToForm();
  }
  function changeRole(key) {
    setRole(key); setNeeded(null); closeAssign(); setTarget(null); setSaveError(""); setNotice("");
  }
  const needle = search.trim().toLowerCase();
  const candidates = (data?.members || []).filter(member => member.id !== assignmentMode?.declined?.member_id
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
        onChange={e => { const value = e.target.value; if (value && value >= from && value <= to) { setDay(value); setNeeded(null); closeAssign(); setTarget(null); setSaveError(""); setNotice(""); } }} /></label>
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
            <strong>{counts.confirmed}{target ? <small> / {target}</small> : null}</strong>
            <span>{target ? "Day target" : "Confirmed"}</span>
          </button>;
        })}
      </div>
      {editable && data.portal ? <details className="event-staffing-day-target">
        <summary>Member portal · Join requests ({data.portal.requests.filter(row => row.status === "pending").length})</summary>
        <div className="event-staffing-assign">
          <strong>{data.portal.published ? "Published to Event Team members" : "Not published"}</strong>
          <p>Review the shifts and open spots for this day before sharing them with signed-in members.</p>
          {data.portal.published
            ? <button type="button" disabled={busy} onClick={() => save("portal-unpublish", {})}>Stop taking requests</button>
            : <button type="button" disabled={busy} onClick={() => { setNotice(""); setSaveError(""); setPublishReviewOpen(true); }}>Review &amp; publish</button>}
          {data.portal.requests.map(row => <article key={row.id} className="event-staffing-person">
            <strong>{row.name}</strong>
            <p>{STAFFING_ROLES.find(item => item.id === row.role)?.label} · {row.station || "General duty"} · {inviteTime(row.start)}–{inviteTime(row.end)}</p>
            {row.status === "pending" ? <div className="event-staffing-shift-actions">
              <button type="button" disabled={busy} onClick={() => save("portal-decline", { requestId: row.id })}>Decline</button>
              <button type="button" className="event-staffing-primary" disabled={busy} onClick={() => save("portal-accept", { requestId: row.id })}>Approve &amp; assign</button>
            </div> : <span>{row.status === "accepted" ? "Approved" : "Declined"}</span>}
          </article>)}
          {!data.portal.requests.length ? <small>No join requests yet.</small> : null}
        </div>
      </details> : null}
      {!editable ? <p className="event-staffing-note">View only</p> : <>
        <div className="event-staffing-controls">
          {onAgenda ? <button type="button" disabled={busy} onClick={() => onAgenda(day)}><EventIcon name="clock" /> Plan in Agenda</button> : null}
          <button type="button" className="event-staffing-primary" disabled={busy} aria-expanded={assign} onClick={() => assign ? closeAssign() : openAssign()}>
            <EventIcon name="plus-circle" /> {assign ? "Close form" : "Assign member"}
          </button>
        </div>
        {!shiftReady ? <p className="event-staffing-note">Apply the Shift Coverage SQL update to manage shift targets.</p> : null}
        <details className="event-staffing-day-target"><summary>Optional day target</summary>
          <form onSubmit={e => { e.preventDefault(); save("need", { role, needed: Number(needed ?? needFor(role)) }); }}>
            <label>Required for the day<input aria-label="Required count" type="number" min="0" max="100" required disabled={busy}
              value={needed ?? needFor(role)} onChange={e => setNeeded(e.target.value)} /></label>
            <button type="submit" disabled={busy || needed === null || needed === ""}>Save day target</button>
          </form>
        </details>
      </>}
      {editable && target ? <form ref={editForm} className="event-staffing-assign"
        onSubmit={e => { e.preventDefault(); save("shift-target", { role, station: target.station, start: target.start, end: target.end, needed: Number(target.needed) }); }}>
        <strong>{target.locked ? "Edit shift target" : "Add shift target"}</strong>
        {target.locked ? <span>{target.station || "General duty"} · {target.start}–{target.end}</span> : <>
          <label>{role === "instructor" ? "Station" : "Location / duty"}<input value={target.station} required={role === "instructor"} maxLength={140} disabled={busy}
            onChange={e => setTarget({ ...target, station: e.target.value })} /></label>
          <div className="event-staffing-time">
            <label>From<input type="time" required value={target.start} disabled={busy} onChange={e => setTarget({ ...target, start: e.target.value })} /></label>
            <label>To<input type="time" required value={target.end} disabled={busy} onChange={e => setTarget({ ...target, end: e.target.value })} /></label>
          </div>
        </>}
        <label>Required for this shift<input type="number" required min={target.locked ? 0 : 1} max="100" value={target.needed} disabled={busy}
          onChange={e => setTarget({ ...target, needed: e.target.value })} /></label>
        {target.locked ? <small>Set 0 to remove only the target. Assignments stay saved.</small> : null}
        <div className="event-staffing-shift-actions">
          <button type="button" disabled={busy} onClick={() => setTarget(null)}>Cancel</button>
          <button type="submit" className="event-staffing-primary" disabled={busy || target.needed === "" || !target.start || !target.end || target.start >= target.end}>Save shift target</button>
        </div>
      </form> : null}
      {editable && assign ? <form ref={editForm} className="event-staffing-assign" onSubmit={e => {
        e.preventDefault();
        if (assignmentMode?.declined) save("shift-replace", { declinedId: assignmentMode.declined.id, memberId: person });
        else save("assign", { role, memberId: person, station: place, start, end });
      }}>
        {assignmentMode ? <><strong>{assignmentMode.declined ? `Replace ${assignmentMode.declined.member_name}` : "Assign to shift"}</strong>
          <span>{place || "General duty"} · {start}–{end} (Cairo)</span></> : null}
        {loadingDirectory ? <span role="status">Loading active members…</span> : null}
        <label>Search directory<input type="search" value={search} disabled={busy} onChange={e => setSearch(e.target.value)} placeholder="Name, governorate, experience" /></label>
        <label>Member<select value={person} required disabled={loadingDirectory || busy} onChange={e => setPerson(e.target.value)}>
          <option value="">Select an active member</option>{displayed.map(m => <option key={m.id} value={m.id}>{m.name}{m.governorate ? ` · ${m.governorate}` : ""}</option>)}
        </select></label>
        {candidates.length > 50 ? <small>Showing 50 matches. Search to narrow the list.</small> : null}
        {!assignmentMode ? <>
          <label>{role === "instructor" ? "Station" : "Location / duty"}<input value={place} onChange={e => setPlace(e.target.value)} required={role === "instructor"} maxLength={140} disabled={busy} /></label>
          <div className="event-staffing-time"><label>From<input type="time" value={start} onChange={e => setStart(e.target.value)} required disabled={busy} /></label>
            <label>To<input type="time" value={end} onChange={e => setEnd(e.target.value)} required disabled={busy} /></label></div>
        </> : null}
        <div className="event-staffing-shift-actions">
          <button type="button" disabled={busy} onClick={closeAssign}>Cancel</button>
          <button type="submit" className="event-staffing-primary" disabled={busy || !person || !start || !end || end <= start}>{assignmentMode?.declined ? "Save replacement" : "Save assignment"}</button>
        </div>
      </form> : null}
      <div className="event-staffing-rows">
        {watchReplies ? <button type="button" className="event-staffing-refresh" disabled={busy} onClick={() => refresh(n => n + 1)}>Refresh responses</button> : null}
        {!slots.length ? <p className="event-staffing-empty">No shifts for this role and day.</p> : null}
        {slots.map(slot => <section key={slot.key} className="event-staffing-shift">
          <div className="event-staffing-shift-heading">
            <div><h4>{slot.station || "General Team"}</h4><p>{slot.start}–{slot.end} · Cairo</p></div>
            <span className={slot.required && !slot.missing ? "is-covered" : slot.missing ? "is-missing" : ""}>
              {slot.missing ? `${slot.missing} missing` : slot.required ? "Covered" : "No target"}
            </span>
          </div>
          <dl className="event-staffing-shift-metrics">
            <div><dt>Required</dt><dd>{slot.required || "—"}</dd></div>
            <div><dt>Confirmed</dt><dd>{slot.confirmed}</dd></div>
            <div><dt>Awaiting reply</dt><dd>{slot.pending}</dd></div>
            <div><dt>Missing</dt><dd>{slot.required ? slot.missing : "—"}</dd></div>
          </dl>
          {editable ? <div className="event-staffing-shift-actions">
            {slot.agendaSlotId && onAgenda ? <button type="button" disabled={busy} onClick={() => onAgenda(day,slot.agendaSlotId)}>Edit in Agenda</button>
              : shiftReady && slot.required > 0 && !slot.agendaSlotId ? <button type="button" disabled={busy} onClick={() => openTarget(slot)}>Edit target</button> : null}
            <button type="button" className="event-staffing-primary" disabled={busy} onClick={() => openAssign(slot)}>Assign to shift</button>
          </div> : null}
          {slot.rows.length ? <details className="event-staffing-shift-members">
            <summary>Team members ({slot.rows.length}){slot.rows.some(item => item.response === "declined") ? ` · ${slot.rows.filter(item => item.response === "declined").length} declined` : ""}</summary>
            <div className="event-staffing-member-list">{slot.rows.map(item => {
          const inviteState = summaries.get(item.id);
          return (
          <article key={item.id} className="event-staffing-person">
            <div className="event-staffing-person-title"><div><strong>{item.member_name}</strong></div>
              <span className={`event-staffing-state is-${item.response}`}>{labels[item.response]}</span></div>
            {editable && item.response === "pending" && day >= nowDay() ? <div className="event-staffing-invite-action">
              {inviteState ? <small>{Date.parse(inviteState.expires_at) <= Date.now() ? "Previous invite expired" : ({ sent: "Invitation sent", unconfirmed: "Delivery not confirmed", sending: "Delivery not yet confirmed" })[inviteState.delivery]}</small> : null}
              <button type="button" className="event-staffing-primary" disabled={busy} onClick={() => invite(item)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>
                {inviteState ? "Resend invite" : "Invite by Email"}
              </button>
            </div> : null}
            <div className="event-staffing-person-actions">
              {item.response === "declined" && replaced.has(item.id) ? <span>Replacement assigned</span> : null}
              {editable && shiftReady && item.response === "declined" && !replaced.has(item.id) && day >= nowDay()
                ? <button type="button" className="event-staffing-primary" disabled={busy} onClick={() => openAssign(slot, item)}>Assign Replacement</button> : null}
              {editable && item.response === "pending" ? <button type="button" disabled={busy} onClick={() => save("response", { assignmentId: item.id, value: "confirmed", expectedResponse: item.response })}>Confirm</button> : null}
              {editable && item.response !== "declined" && !item.attendance ? <button type="button" disabled={busy} onClick={() => save("response", { assignmentId: item.id, value: "declined", expectedResponse: item.response })}>Mark declined</button> : null}
              {editable && item.response === "confirmed" && day <= nowDay() ? <label className="event-staffing-attendance">Attendance
                <select aria-label={`Attendance for ${item.member_name}`} value={item.attendance || ""} disabled={busy}
                  onChange={e => save("attendance", { assignmentId: item.id, value: e.target.value, expectedResponse: item.response, expectedAttendance: item.attendance })}>
                  <option value="" disabled>Not recorded</option>{STAFFING_ATTENDANCE.map(status => <option value={status} key={status}>{labels[status]}</option>)}
                </select></label> : item.attendance ? <span>{labels[item.attendance]}</span> : null}
            </div>
          </article>
        ); })}</div></details> : <p className="event-staffing-note">No members assigned.</p>}
        </section>)}
      </div>
    </> : null}
    {publishReviewOpen && <EventTeamPublishReview endpoint={endpoint} day={day} eventName={event.eventName}
      onClose={closePublication} onPublished={already => closePublication(true, already ? "This day was already published." : "This day is published to Event Team members.")} />}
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
