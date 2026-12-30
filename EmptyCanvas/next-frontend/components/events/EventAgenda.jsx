"use client";

import { useEffect, useRef, useState } from "react";
import EventStaffingSheet from "./EventStaffingSheet";
import EventIcon from "./EventIcon";
import { formatEventClock } from "../../lib/event-time-display.cjs";
import { EventTime12Input } from "./EventTime12Input";

export default function EventAgenda({ event,from,to,day,onDay,canEdit,initialSlot,onStaffing,onSaved }) {
  const endpoint=`/next/api/events/${encodeURIComponent(event.id)}/staffing`;
  const [view,setView]=useState(null);
  const [version,reload]=useState(0);
  const [entry,setEntry]=useState(null);
  const [selectedId,setSelectedId]=useState(null);
  const [notice,setNotice]=useState("");
  const [requestError,setRequestError]=useState("");
  const [busy,setBusy]=useState(false);
  const [deleting,setDeleting]=useState(false);
  const initialRef=useRef(initialSlot);
  const state=view?.day===day ? view : null;
  const data=state?.data;
  const editable=canEdit && data && !data.published;
  const selectedSlot=data?.slots.find(slot => slot.id===selectedId);

  useEffect(() => {
    if (!day) return;
    const controller=new AbortController();
    fetch(`${endpoint}?day=${encodeURIComponent(day)}&agenda=1`,{cache:"no-store",signal:controller.signal})
      .then(async response => {
        const result=await response.json();
        if (!response.ok || !result.ok) throw new Error(result.error || "Could not load Agenda.");
        if (!controller.signal.aborted) setView({day,data:result});
      })
      .catch(error => { if (!controller.signal.aborted) setView({day,error:error.message || "Could not load Agenda."}); });
    return () => controller.abort();
  },[endpoint,day,version]);

  function closeSheet() {
    if (busy) return;
    setEntry(null);setSelectedId(null);setRequestError("");setDeleting(false);
  }

  function edit(slot) {
    setSelectedId(null);
    setEntry(slot ? {id:slot.id,revision:slot.revision,start:slot.start,end:slot.end,label:slot.label}
      : {start:"",end:"",label:""});
    setRequestError("");setNotice("");setDeleting(false);
  }

  useEffect(() => {
    if (!data || !initialRef.current) return;
    const slot=data.slots.find(item => item.id===initialRef.current);
    initialRef.current=null;
    if (slot) { if (editable) edit(slot); else setSelectedId(slot.id); }
  },[data,editable]);

  async function save(action) {
    if (busy || !entry || !editable) return;
    setRequestError("");setNotice("");
    if (action==="agenda-save" && (!entry.start || !entry.end || !(entry.start<entry.end))) {
      setRequestError("Set a valid time range.");return;
    }
    setBusy(true);
    try {
      const body=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        day,action,payload:action==="agenda-delete" ? {id:entry.id,revision:entry.revision} : {
          id:entry.id,revision:entry.revision,start:entry.start,end:entry.end,label:entry.label,
        },
      })});
      const result=await body.json();
      if (!body.ok || !result.ok) throw new Error(result.error || "Could not save Agenda.");
      setEntry(null);setSelectedId(null);setDeleting(false);
      setNotice(action==="agenda-delete" ? "Time slot removed." : "Time slot saved.");
      reload(v => v+1);onSaved?.();
    } catch (error) { setRequestError(error.message || "Could not save Agenda."); }
    finally { setBusy(false); }
  }

  async function closeLegacyRequests() {
    if(!canEdit || !data?.published || busy) return;
    setBusy(true); setRequestError(""); setNotice("");
    try {
      const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({day,action:"portal-unpublish",payload:{}})});
      const result=await res.json();
      if(!res.ok || !result.ok) throw new Error(result.error || "Could not stop legacy requests.");
      setNotice("Legacy shift requests are closed. Existing replies and assignments are preserved.");
      reload(v=>v+1); onSaved?.();
    } catch(error) { setRequestError(error.message); }
    finally { setBusy(false); }
  }

  return <section className="event-agenda event-agenda-compact" aria-label="Agenda time slots">
    <div className="event-agenda-toolbar">
      {from !== to && <input aria-label="Event day" type="date" value={day} min={from} max={to} disabled={busy || Boolean(entry)} onChange={e => {
        const next=e.target.value;
        if(next && next>=from && next<=to){setNotice("");setRequestError("");setSelectedId(null);onDay(next);}
      }}/>}
      {editable && <button type="button" className="event-agenda-primary" disabled={busy} aria-haspopup="dialog" onClick={() => edit(null)}><span aria-hidden="true">+</span> Add time slot</button>}
    </div>
    {state?.error ? <p role="alert">{state.error} <button type="button" onClick={() => reload(v => v+1)}>Retry</button></p>
      : !data && <p role="status">Loading Agenda…</p>}
    {data?.published && <p className="event-agenda-note">Legacy shift requests are active. {canEdit && <button type="button" disabled={busy} onClick={closeLegacyRequests}>Stop legacy requests</button>}</p>}
    {!entry && requestError && <p role="alert">{requestError}</p>}
    {notice && <p role="status">{notice} {onStaffing && <button type="button" onClick={() => onStaffing(day)}>View Staffing</button>}</p>}
    {data && !data.slots.length && <p className="event-agenda-note">No time slots for this day.</p>}
    {data?.slots.length > 0 && <ol className="event-agenda-slots" aria-label="Time slots">{data.slots.map(slot =>
      <li key={slot.id}>
        <button type="button" className="event-agenda-list-card" aria-haspopup="dialog" disabled={busy} onClick={() => {setSelectedId(slot.id);setNotice("");setRequestError("");}}>
          <span className="event-agenda-card-icon"><EventIcon name="clock"/></span>
          <span className="event-agenda-card-copy">
            <strong>{formatEventClock(slot.start)} – {formatEventClock(slot.end)}</strong>
            {slot.label && <small>{slot.label}</small>}
          </span>
          <span className="event-agenda-card-chevron"><EventIcon name="chevron-right"/></span>
        </button>
      </li>)}</ol>}
    {selectedSlot && !entry && <EventStaffingSheet title={selectedSlot.label || "Time slot"} icon="clock" closeLabel="Close time slot" busy={busy} onClose={closeSheet}>
      <div className="event-agenda event-agenda-sheet">
        <section className="event-agenda-sheet-panel">
          <div className="event-agenda-sheet-range"><EventIcon name="clock"/><strong>{formatEventClock(selectedSlot.start)} – {formatEventClock(selectedSlot.end)}</strong></div>
          <time className="event-agenda-sheet-date" dateTime={day}>{new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(day+"T00:00:00Z"))}</time>
        </section>
        {editable && <button type="button" className="event-agenda-sheet-primary" onClick={() => edit(selectedSlot)}><EventIcon name="edit-3"/> Edit slot</button>}
      </div>
    </EventStaffingSheet>}
    {entry && <EventStaffingSheet title={entry.id ? "Edit time slot" : "Add time slot"} icon="clock" busy={busy} closeLabel="Close time slot editor" onClose={closeSheet}>
      <form className="event-agenda event-agenda-sheet event-station-planner__form event-agenda-form event-agenda-sheet-form" onSubmit={e => {e.preventDefault();void save("agenda-save");}}>
      <fieldset disabled={busy || !editable}>
        <label>Slot title (optional)<input maxLength={80} value={entry.label} placeholder="e.g. Morning activities"
          onChange={e => setEntry({...entry,label:e.target.value})} /></label>
        <div className="event-agenda-time-fields">
          <div className="event-agenda-clock-field"><span>From</span><EventTime12Input label="From" required value={entry.start} onChange={value => setEntry(prev => ({...prev,start:value}))} /></div>
          <div className="event-agenda-clock-field"><span>To</span><EventTime12Input label="To" required value={entry.end} onChange={value => setEntry(prev => ({...prev,end:value}))} /></div>
        </div>
      </fieldset>
        {requestError && <p role="alert">{requestError} <button type="button" disabled={busy} onClick={() => {closeSheet();reload(v => v+1);}}>Discard draft &amp; reload</button></p>}
        {deleting ? <div className="event-agenda-remove">
          <p>Remove this time slot?</p>
          <button type="button" disabled={busy} onClick={() => setDeleting(false)}>Keep slot</button>
          <button type="button" className="event-agenda-sheet-danger" disabled={busy || !editable} onClick={() => void save("agenda-delete")}>Confirm removal</button>
        </div> : <>
          <div className="event-agenda-sheet-actions">
            <button type="button" disabled={busy} onClick={closeSheet}>Cancel</button>
            <button type="submit" className="event-agenda-sheet-primary" disabled={busy || !editable}>{busy ? "Saving…" : "Save time slot"}</button>
          </div>
          {entry.id && <button type="button" className="event-agenda-sheet-remove" disabled={busy || !editable} onClick={() => setDeleting(true)}><EventIcon name="trash-2"/> Remove slot</button>}
        </>}
      </form>
    </EventStaffingSheet>}
  </section>;
}
