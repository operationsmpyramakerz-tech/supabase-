"use client";

import { useEffect, useRef, useState } from "react";
import { STAFFING_ROLES } from "../../lib/event-staffing.mjs";
import { CoverageDay } from "./EventStationCoverage";
import EventIcon from "./EventIcon";

export default function EventAgenda({ event,from,to,day,onDay,canEdit,initialSlot,onStaffing,onSaved }) {
  const endpoint=`/next/api/events/${encodeURIComponent(event.id)}/staffing`;
  const [view,setView]=useState(null);
  const [version,reload]=useState(0);
  const [entry,setEntry]=useState(null);
  const [notice,setNotice]=useState("");
  const [requestError,setRequestError]=useState("");
  const [busy,setBusy]=useState(false);
  const [deleting,setDeleting]=useState(false);
  const [station,setStation]=useState("");
  const editRef=useRef(null);
  const initialRef=useRef(initialSlot);
  const state=view?.day===day ? view : null;
  const data=state?.data;
  const editable=canEdit && data && !data.published;
  const options=(event.projects || []).filter(p => p.componentId && p.title);
  const selectable=options.filter(p => !entry?.stations.some(row => row.componentId===p.componentId));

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

  function edit(slot) {
    setEntry(slot ? {...slot,stations:slot.stations.map(row => ({...row,counts:{...row.counts}}))}
      : {start:"",end:"",label:"",stations:[]});
    setStation("");setRequestError("");setNotice("");setDeleting(false);
    requestAnimationFrame(() => editRef.current?.scrollIntoView({block:"nearest"}));
  }

  useEffect(() => {
    if (!data || !initialRef.current) return;
    const slot=data.slots.find(item => item.id===initialRef.current);
    initialRef.current=null;
    if (slot && editable) edit(slot);
  },[data,editable]);

  function addStation() {
    const project=selectable.find(p => p.componentId===station);
    if (!project) return;
    setEntry(prev => ({...prev,stations:[...prev.stations,{componentId:project.componentId,title:project.title,counts:{}}]}));
    setStation("");
  }

  async function save(action) {
    if (busy || !entry || !editable) return;
    setRequestError("");setNotice("");
    if (action==="agenda-save" && (!(entry.start<entry.end) ||
        entry.stations.some(row => !Object.values(row.counts).some(value => Number(value)>0)))) {
      setRequestError("Set a valid time range and at least one required person per station.");return;
    }
    setBusy(true);
    try {
      const body=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        day,action,payload:action==="agenda-delete" ? {id:entry.id,revision:entry.revision} : {
          id:entry.id,revision:entry.revision,start:entry.start,end:entry.end,label:entry.label,
          stations:entry.stations.map(row => ({componentId:row.componentId,
            counts:Object.fromEntries(Object.entries(row.counts).map(([role,value]) => [role,Number(value)]))})),
        },
      })});
      const result=await body.json();
      if (!body.ok || !result.ok) throw new Error(result.error || "Could not save Agenda.");
      setEntry(null);setDeleting(false);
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

  return <div className="event-agenda">
    <p>Set the time once, then place the stations that run in that slot. Daily headcount is planned separately in Staffing. All times are Cairo time.</p>
    <div className="event-agenda-toolbar">
      {!busy && !entry ? <CoverageDay {...{from,to,day}} onDay={next => {setNotice("");setRequestError("");onDay(next);}} /> : <p>Event day · <time>{day}</time></p>}
      {editable && !entry && <button type="button" className="event-agenda-primary" onClick={() => edit(null)}><EventIcon name="plus-circle" /> Add time slot</button>}
    </div>
    {state?.error ? <p role="alert">{state.error} <button type="button" onClick={() => reload(v => v+1)}>Retry</button></p>
      : !data && <p role="status">Loading Agenda…</p>}
    {data?.published && <p className="event-agenda-note">This day uses the old shift-request publication. Stop legacy requests to edit the schedule. {canEdit && <button type="button" disabled={busy} onClick={closeLegacyRequests}>Stop legacy requests</button>}</p>}
    {data?.legacyTargets > 0 && <p className="event-agenda-note">Earlier shift targets are still saved. To link one here, use its original station, time and role count.</p>}
    {notice && <p role="status">{notice} <button type="button" onClick={() => onStaffing(day)}>View Staffing</button></p>}
    {entry && <form className="event-station-planner__form event-agenda-form" ref={editRef} onSubmit={e => {e.preventDefault();void save("agenda-save");}}>
      <h4>{entry.id ? "Edit time slot" : "Add time slot"}</h4>
      <fieldset disabled={busy || !editable}>
        <label>Slot title (optional)<input maxLength={80} value={entry.label} placeholder="e.g. Morning activities"
          onChange={e => setEntry({...entry,label:e.target.value})} /></label>
        <div className="event-station-planner__grid">
          <label>From<input type="time" required value={entry.start} onChange={e => setEntry({...entry,start:e.target.value})} /></label>
          <label>To<input type="time" required value={entry.end} onChange={e => setEntry({...entry,end:e.target.value})} /></label>
        </div>
        <div className="event-agenda-place">
          <label>Place a station<select value={station} onChange={e => setStation(e.target.value)} disabled={!selectable.length}>
            <option value="">{selectable.length ? "Choose a station" : "No more stations to place"}</option>
            {selectable.map(project => <option key={project.componentId} value={project.componentId}>{project.title}</option>)}
          </select></label>
          <button type="button" onClick={addStation} disabled={!station}>Place station</button>
        </div>
        {!options.length && <p>Add stations in the Stations tab first. You can still save an empty slot.</p>}
        {entry.stations.map(row => <div className="event-agenda-station" key={row.componentId}>
          <div><strong>{row.title}</strong><button type="button" aria-label={`Remove ${row.title} from this slot`} onClick={() => setEntry(prev=>({...prev,stations:prev.stations.filter(item => item.componentId!==row.componentId)}))}>Remove</button></div>
          <div className="event-agenda-counts">{STAFFING_ROLES.map(role => <label key={role.id}>{role.label}
            <input aria-label={`${row.title} ${role.label}`} type="number" min={0} max={100} step={1} inputMode="numeric" placeholder="0"
              value={row.counts[role.id] ?? ""} onChange={e => {
                const value=e.target.value;
                setEntry(prev => ({...prev,stations:prev.stations.map(item => item.componentId===row.componentId
                  ? {...item,counts:{...item.counts,[role.id]:value}} : item)}));
              }} /></label>)}</div>
        </div>)}
      </fieldset>
      {requestError && <p role="alert">{requestError} <button type="button" disabled={busy} onClick={() => {setEntry(null);setDeleting(false);setRequestError("");reload(v => v+1);}}>Discard draft &amp; reload</button></p>}
      {deleting ? <div className="event-agenda-remove">
        <p>Remove this slot and its unassigned staffing targets?</p>
        <button type="button" disabled={busy || !editable} onClick={() => void save("agenda-delete")}>Confirm removal</button>
        <button type="button" disabled={busy} onClick={() => setDeleting(false)}>Keep slot</button>
      </div> : <div className="event-station-planner__actions">
        <button type="submit" className="event-station-planner__primary" disabled={busy || !editable}>{busy ? "Saving…" : "Save time slot"}</button>
        <button type="button" disabled={busy} onClick={() => {setEntry(null);setRequestError("");}}>Cancel</button>
        {entry.id && <button type="button" disabled={busy || !editable} onClick={() => setDeleting(true)}>Remove slot</button>}
      </div>}
    </form>}
    {data && !data.slots.length && !entry && <p className="event-agenda-note">No time slots for this day.</p>}
    {data?.slots.length > 0 && <ol className="event-agenda-slots" aria-label="Time slots">{data.slots.map(slot =>
      <li key={slot.id} className="event-agenda-slot">
        <div className="event-agenda-slot-head">
          <span><EventIcon name="clock" /><strong>{slot.start} – {slot.end}</strong>{slot.label && <small>{slot.label}</small>}</span>
          {editable && <button type="button" disabled={busy || Boolean(entry)} onClick={() => edit(slot)}>{slot.stations.length ? "Edit slot" : "Place stations"}</button>}
        </div>
        {slot.stations.length ? <ul>{slot.stations.map(row => <li key={row.componentId}>
          <strong>{row.title}</strong><span>{STAFFING_ROLES.filter(role => row.counts[role.id]).map(role => `${row.counts[role.id]} ${role.label.toLowerCase()}`).join(" · ")}</span>
        </li>)}</ul> : <p>No stations placed yet.</p>}
      </li>)}</ol>}
  </div>;
}
