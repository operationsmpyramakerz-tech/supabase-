"use client";

import { useEffect, useRef, useState } from "react";
import { STAFFING_ROLES } from "../../lib/event-staffing.mjs";
import { readStationPlan } from "../../lib/event-station-planning.mjs";
import EventIcon from "./EventIcon";

export default function EventStationPlanner({ event, canAddStation, needsPassword, refreshDetails, onStaffing, onAgenda, selectedDay }) {
  const [mode, setMode] = useState("");
  const [catalogue, setCatalogue] = useState(null);
  const [loadVersion, reload] = useState(0);
  const [loadingError, setLoadingError] = useState("");
  const [selected, setSelected] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [cost, setCost] = useState("0");
  const from = String(event.eventStartDate || "").slice(0, 10);
  const to = String(event.eventEndDate || event.eventStartDate || "").slice(0, 10);
  const [day, setDay] = useState(from);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("16:00");
  const [counts, setCounts] = useState({});
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null);
  const formRef = useRef(null);
  const general = mode === "general";
  const existing = new Set((event.projects || []).map(row => row.componentId));
  const choices = catalogue?.filter(row => !existing.has(row.id));

  useEffect(() => {
    if (mode !== "station" || catalogue) return;
    const controller = new AbortController();
    setLoadingError("");
    fetch("/next/api/events/components?activeOnly=1", { cache: "no-store", signal: controller.signal })
      .then(async res => {
        const source = await res.json();
        if (!res.ok) throw new Error(source.error);
        if (!controller.signal.aborted) setCatalogue((source.components || []).filter(row => row.category === "project" && row.isActive));
      }).catch(e => { if (!controller.signal.aborted) setLoadingError(e.message || "Could not load Event Components."); });
    return () => controller.abort();
  }, [mode, catalogue, loadVersion]);

  function open(next) {
    setMode(next);setSelected("");setQuantity("1");setCost("0");setCounts({});
    setDay(selectedDay || from);setStart("09:00");setEnd("16:00");setPassword("");setError("");setSaved(null);
    if (next) requestAnimationFrame(() => formRef.current?.scrollIntoView({ block:"nearest" }));
  }

  async function save(e) {
    e.preventDefault();
    if (saving) return;
    setError("");
    const payload = general
      ? { day,start,end,counts:Object.fromEntries(Object.entries(counts).map(([key,value]) => [key,Number(value)])) }
      : { componentId:selected,quantity:Number(quantity),workingCost:Number(cost) };
    try {
      if (general) readStationPlan(payload,{general:true});
      else if (!selected || existing.has(selected)) throw new Error("Choose a new Project Resource.");
      setSaving(true);
      const res = await fetch(`/next/api/events/${encodeURIComponent(event.id)}/staffing`, {
        method:"POST", headers:{ "Content-Type":"application/json" },
        body:JSON.stringify({ day,action:general ? "general-team-plan" : "station-add",payload,
          ...(!general && needsPassword ? {authorizationPassword:password} : {}) }),
      });
      const result = await res.json();
      if (!res.ok || !result.ok) throw new Error(result.error || "Could not save the station.");
      open("");
      setSaved({ day,general,label:general ? "General Team shift saved." : "Station added. Schedule it in Agenda." });
      void refreshDetails?.(day);
    } catch (e) { setError(e.message || "Could not save the plan."); }
    finally { setSaving(false); }
  }

  if (!from) return null;
  return <section className="event-station-planner" aria-label="Station planning">
    <div className="event-station-planner__actions">
      {canAddStation && <button type="button" className="event-station-planner__primary" disabled={saving} aria-expanded={mode === "station"} onClick={() => open(mode === "station" ? "" : "station")}><EventIcon name="plus-circle" /> Add Station</button>}
      <button type="button" disabled={saving} aria-expanded={general} onClick={() => open(general ? "" : "general")}><EventIcon name="user" /> General Team</button>
    </div>
    {saved && <div className="event-station-planner__notice" role="status">{saved.label} <button type="button" onClick={() => (saved.general ? onStaffing : onAgenda)(saved.day)}>{saved.general ? "View Staffing" : "Open Agenda"}</button></div>}
    {mode && <form ref={formRef} onSubmit={save} className="event-station-planner__form">
      <h4>{general ? "General Team shift" : "Add Station"}</h4>
      <p>{general ? "For the team covering the whole event, not a specific station." : "Choose a Project Resource. Schedule it and set the headcount from Agenda."}</p>
      {!general && <>
        {loadingError && <p role="alert">{loadingError} <button type="button" onClick={() => reload(v => v + 1)}>Retry</button></p>}
        <label>Project Resource<select value={selected} disabled={saving || !catalogue} required onChange={e => {
          setSelected(e.target.value);
          setQuantity(String(Math.max(1,choices.find(row => row.id === e.target.value)?.defaultQuantity || 1)));setCost("0");
        }}><option value="">{catalogue ? "Choose a project" : "Loading projects…"}</option>{choices?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        {choices?.length === 0 && <p>No other active Project Resources are available.</p>}
        <div className="event-station-planner__grid">
          <label>Project quantity<input type="number" min="1" max="100000" step="1" required value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
          <label>Working cost (EGP)<input type="number" min="0" max="100000000" step=".01" required value={cost} onChange={e => setCost(e.target.value)} /></label>
        </div>
        {needsPassword && <label>Admin password<input type="password" required autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} /></label>}
      </>}
      {general && <>
        <label>Event day<input type="date" required value={day} min={from} max={to} onChange={e => setDay(e.target.value)} /></label>
        <div className="event-station-planner__grid">
          <label>Shift start (Cairo)<input type="time" required value={start} onChange={e => setStart(e.target.value)} /></label>
          <label>Shift end (Cairo)<input type="time" required value={end} onChange={e => setEnd(e.target.value)} /></label>
        </div>
        <fieldset><legend>People required</legend><div className="event-station-planner__grid">
          {STAFFING_ROLES.filter(role => role.id !== "instructor").map(role => <label key={role.id}>{role.label}<input type="number" min="0" max="100" step="1" inputMode="numeric" value={counts[role.id] ?? ""} placeholder="0" onChange={e => setCounts(prev => ({ ...prev,[role.id]:e.target.value }))} /></label>)}
        </div></fieldset>
      </>}
      {error && <p className="event-station-planner__error" role="alert">{error}</p>}
      <div className="event-station-planner__actions">
        <button type="submit" className="event-station-planner__primary" disabled={saving || (!general && !selected)}>{saving ? "Saving…" : general ? "Save General Team" : "Save Station"}</button>
        <button type="button" disabled={saving} onClick={() => open("")}>Cancel</button>
      </div>
    </form>}
  </section>;
}
