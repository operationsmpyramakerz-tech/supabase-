"use client";

import { useEffect, useMemo, useState } from "react";
import { inviteDate, inviteTime } from "../../lib/event-staffing-invite.mjs";

const roles = { instructor: "Instructor", usher: "Usher", organizer: "Organizer" };
const statusLabels = { pending: "Awaiting review", accepted: "Accepted", declined: "Declined", cancelled: "Cancelled", closed: "Closed" };
const dateKey = (day, shift = 0) => new Date(Date.UTC(+day.slice(0,4), +day.slice(5,7) - 1 + shift, 1)).toISOString().slice(0,10);
const slotKey = row => [row.event_id, row.day, row.role].join("|");
const dayKey = row => [row.event_id,row.day].join("|");
const fee=v=>new Intl.NumberFormat("en-EG",{maximumFractionDigits:2}).format(Number(v))+" EGP";
const formatSchedule=value=>{const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",hour:"numeric",minute:"2-digit",hour12:true}).format(date).toUpperCase():"";};
const eventDate=()=>{if(typeof window==="undefined")return {};const q=new URLSearchParams(window.location.search);const event=q.get("event"),day=q.get("day");return /^[0-9a-f-]{36}$/.test(event||"")&&/^\d{4}-\d{2}-\d{2}$/.test(day||"")&&Number.isFinite(Date.parse(day))?{event,day}:{};};
const timeRange = row => inviteTime(row.start) + "–" + inviteTime(row.end) + " Cairo time";
const monthFormatter = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", year: "numeric", month: "long" });
const cairoToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export default function EventTeamMemberCalendar({ requestJson }) {
  const [month, setMonth] = useState(() => dateKey(cairoToday()));
  const [view, setView] = useState(null);
  const [day, setDay] = useState("");
  const [eventId, setEventId] = useState("");
  const [choice, setChoice] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(()=>{const link=eventDate();if(link.day){setMonth(dateKey(link.day));setDay(link.day);setEventId(link.event);}},[]);

  useEffect(() => {
    const ctl = new AbortController();
    requestJson(`/next/api/events/team/public?month=${encodeURIComponent(month)}`, { signal: ctl.signal })
      .then(data => { if (!ctl.signal.aborted) setView({ month, ...data }); })
      .catch(err => { if (!ctl.signal.aborted) setError(err.message); });
    return () => ctl.abort();
  }, [month, revision, requestJson]);

  const data = view?.month === month ? view : null;
  const slots = useMemo(() => data?.slots || [], [data]);
  const applications = data?.applications || [];
  const byDay = new Set(slots.map(row => row.day));
  const bySlot = new Map(applications.map(row => [slotKey(row), row.status]));
  const byEventDay=new Map(applications.map(row=>[dayKey(row),row]));
  const events = new Map(slots.filter(row => !day || row.day === day).map(row => [row.event_id, row]));
  // Display the earliest date on the event card when it has several days.
  for (const row of slots) if ((!day || row.day === day) && row.day < events.get(row.event_id)?.day) events.set(row.event_id, row);
  const event = events.get(eventId);
  const eventSlots = slots.filter(row => row.event_id === eventId && (!day || row.day === day));
  const date = new Date(month + "T00:00:00Z");
  const skip = (date.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth()+1, 0)).getUTCDate();

  function changeMonth(next) {
    setError("");setNotice("");setDay("");setEventId("");setChoice("");setMonth(next);setRevision(x=>x+1);
  }

  async function apply(row,decline=false) {
    if (!row || busy) return;
    const response=byEventDay.get(dayKey(row));
    if(response?.status==="accepted" && response.role) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await requestJson("/next/api/events/team/public", { method:"POST",body:JSON.stringify({
        action:"apply", payload:{eventId:row.event_id,day:row.day,role:row.role,unitCost:Number(row.unit_cost),decision:decline?"declined":"accepted"},
      }) });
      setNotice(decline?"Availability updated.":"Role accepted successfully.");
      setChoice("");setRevision(x => x+1);
    } catch (err) { setError(err.message); setRevision(x=>x+1); }
    finally { setBusy(false); }
  }

  return <section className="et-member-body" aria-label="Available events">
    <div className="et-group et-calendar">
      <div className="et-calendar-head">
        <button type="button" aria-label="Previous month" disabled={busy} onClick={()=>changeMonth(dateKey(month,-1))}>‹</button>
        <h2>{monthFormatter.format(date)}</h2>
        <button type="button" aria-label="Next month" disabled={busy} onClick={()=>changeMonth(dateKey(month,1))}>›</button>
      </div>
      <div className="et-calendar-grid">
        {["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(d=><span key={d}>{d}</span>)}
        {Array.from({length:skip},(_,i)=><span aria-hidden="true" key={"empty"+i} />)}
        {Array.from({length:days},(_,i)=>{
          const key=month.slice(0,8)+String(i+1).padStart(2,"0");
          return <button type="button" key={key} aria-label={inviteDate(key)+(byDay.has(key) ? ", available events" : "")}
            className={byDay.has(key) ? "et-day-open" : ""} aria-pressed={day===key} aria-current={key===cairoToday() ? "date" : undefined}
            disabled={busy} onClick={()=>{setDay(day===key ? "" : key);setEventId("");setChoice("");setNotice("");}}>{i+1}</button>;
        })}
      </div>
      {day ? <button className="et-text-button" type="button" disabled={busy} onClick={()=>{setDay("");setEventId("");setChoice("");}}>Show whole month</button> : null}
    </div>
    {error ? <div className="et-portal-notice is-error" role="alert">{error} <button className="et-text-button" type="button" onClick={()=>{setError("");setRevision(x=>x+1);}}>Refresh</button></div> : null}
    {notice ? <p className="et-portal-notice" role="status">{notice}</p> : null}
    {!data && !error ? <p role="status">Loading available events…</p> : null}
    {event ? <section className="et-group et-portal-event">
      <button type="button" className="et-text-button" disabled={busy} onClick={()=>{setEventId("");setChoice("");}}>‹ Back to events</button>
      <h2>{event.event_name}</h2>
      <p>{[event.event_code,event.venue_name,event.governorate].filter(Boolean).join(" · ")}</p>
      {event.event_start&&<p>{inviteDate(event.day)} · {formatSchedule(event.event_start)} – {formatSchedule(event.event_end)}</p>}
      {event.stations?.length>0 && <div><h3>Stations</h3><ul>{event.stations.map((name,i)=><li key={i}>{name}</li>)}</ul></div>}
      {event.agenda?.length>0 && <div><h3>Agenda · {inviteDate(event.day)}</h3><ul>{event.agenda.map((slot,i)=><li key={i}>{inviteTime(slot.start)} – {inviteTime(slot.end)} · {slot.label}</li>)}</ul></div>}
      <form onSubmit={e=>{e.preventDefault();apply(eventSlots.find(o=>slotKey(o)===choice));}}>
        <fieldset className="et-portal-options">
          <legend>Choose a role</legend>
          {eventSlots.map(row => {
            const key=slotKey(row), status=bySlot.get(key), accepted=byEventDay.get(dayKey(row));
            return <label key={key} className="et-portal-shift">
              <input type="radio" name="portal-shift" checked={choice===key} disabled={busy||!row.remaining||(accepted?.status==="accepted"&&Boolean(accepted.role))} onChange={()=>setChoice(key)} />
              <span><strong>{row.role_label || roles[row.role] || row.role}</strong>
                <small>{inviteDate(row.day)} · {row.needed} required · {row.remaining} available</small>
                <small>{fee(row.unit_cost)} / person{status==="accepted"?" · Accepted":""}</small></span>
            </label>;
          })}
        </fieldset>
        <button className="event-team-public-primary" type="submit" disabled={!choice||busy}>{busy?"Saving…":"Accept role"}</button>
      </form>
      {(!byEventDay.get(dayKey(event)) || byEventDay.get(dayKey(event))?.status==="declined") && <button className="et-text-button" type="button" disabled={busy||byEventDay.get(dayKey(event))?.status==="declined"} onClick={()=>apply(event,true)}>Decline event day</button>}
    </section> : data ? <section className="et-group et-portal-event">
      <h2>{day ? inviteDate(day) : "Available events"}</h2>
      {events.size ? [...events.values()].map(row=><button type="button" className="et-event-card" key={row.event_id} disabled={busy}
        onClick={()=>{setDay(row.day);setEventId(row.event_id);setChoice("");setNotice("");}}>
        <strong>{row.event_name}</strong><small>{[inviteDate(row.day),row.venue_name || row.governorate].filter(Boolean).join(" · ")}</small>
      </button>) : <p>No published events for {day ? "this day" : "this month"}.</p>}
    </section> : null}
    <section className="et-group et-portal-event">
      <h2>My join requests</h2>
      {applications.length ? applications.map(row=><article className="et-portal-request" key={row.id}>
        <strong>{row.event_name}</strong><small>{[row.role_label || roles[row.role] || row.role,inviteDate(row.day),row.unit_cost==null?null:fee(row.unit_cost)].filter(Boolean).join(" · ")}</small>
        <span data-status={row.status}>{statusLabels[row.status]}</span>
      </article>) : data ? <p>No join requests yet.</p> : null}
      {data?.legacyApplications?.length>0 && <details><summary>Previous requests</summary>{data.legacyApplications.map(row=><article className="et-portal-request" key={row.id}><strong>{row.event_name}</strong><small>{[roles[row.role],row.station,inviteDate(row.day),timeRange(row)].filter(Boolean).join(" · ")}</small><span data-status={row.status}>{statusLabels[row.status]}</span></article>)}</details>}
    </section>
  </section>;
}
