"use client";

import { useEffect, useRef, useState } from "react";
import { STAFFING_ROLES } from "../../lib/event-staffing.mjs";
import { readStationPlan } from "../../lib/event-station-planning.mjs";
import EventIcon from "./EventIcon";

function cairoTime(value) {
  const date = new Date(value || "");
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  }).format(date) : "";
}

export default function EventStationPlanner({ event, canAddStation, needsPassword, refreshDetails, onStaffing, selectedDay, shiftProject }) {
  const [mode, setMode] = useState("");
  const [fixedProject, setFixedProject] = useState(null);
  const [catalogue, setCatalogue] = useState(null);
  const [loadVersion, reload] = useState(0);
  const [loadingError, setLoadingError] = useState("");
  const [selected, setSelected] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [cost, setCost] = useState("0");
  const from = String(event.eventStartDate || "").slice(0, 10);
  const to = String(event.eventEndDate || event.eventStartDate || "").slice(0, 10);
  const initialStart = cairoTime(event.eventStartDate) || "09:00";
  const possibleEnd = from === to ? cairoTime(event.eventEndDate) : "";
  const initialEnd = possibleEnd > initialStart ? possibleEnd : initialStart < "16:00" ? "16:00" : "23:59";
  const [day, setDay] = useState(from);
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [counts, setCounts] = useState({});
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null);
  const formRef = useRef(null);
  const general = mode === "general";
  const existing = Boolean(fixedProject) || event.projects?.some(row => row.componentId === selected);

  useEffect(() => {
    if (mode !== "station" || catalogue || fixedProject) return;
    const controller = new AbortController();
    setLoadingError("");
    fetch("/next/api/events/components?activeOnly=1", { cache: "no-store", signal: controller.signal })
      .then(async res => {const source = await res.json(); if (!res.ok) throw new Error(source.error); if (!controller.signal.aborted) setCatalogue((source.components || []).filter(row => row.category === "project" && row.isActive));})
      .catch(e => {if (!controller.signal.aborted) setLoadingError(e.message || "Could not load Event Components.");});
    return () => controller.abort();
  }, [mode, catalogue, loadVersion, fixedProject]);

  const handledShift = useRef(null);
  useEffect(() => {
    if (!canAddStation || !shiftProject || handledShift.current === shiftProject.id || saving) return;
    handledShift.current = shiftProject.id;
    setMode("station");
    setFixedProject(shiftProject.project);
    setSelected(shiftProject.project.componentId);
    setDay(shiftProject.day || from);
    setStart(initialStart); setEnd(initialEnd); setQuantity("1"); setCost("0"); setCounts({});
    setPassword(""); setError(""); setSaved(null);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: "nearest" }));
  }, [canAddStation, shiftProject, saving, from, initialStart, initialEnd]);

  function open(next) {
    setMode(next); setFixedProject(null); setSelected(""); setQuantity("1"); setCost("0"); setCounts({});
    setDay(selectedDay || from); setStart(initialStart); setEnd(initialEnd);
    setPassword(""); setError(""); setSaved(null);
    if (next) requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: "nearest" }));
  }

  async function save(e) {
    e.preventDefault();
    if (saving) return;
    setError("");
    const payload = { day, start, end, counts: Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, Number(value)])) };
    if (!general) Object.assign(payload, { componentId: selected, quantity: Number(quantity), workingCost: Number(cost) });
    try {
      if (!general && !selected) throw new Error("Choose a project.");
      readStationPlan(payload, { general });
      setSaving(true);
      const res = await fetch(`/next/api/events/${encodeURIComponent(event.id)}/staffing`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day, action: general ? "general-team-plan" : "station-plan", payload, ...(!general && needsPassword ? { authorizationPassword: password } : {}) }),
      });
      const result = await res.json();
      if (!res.ok || !result.ok) throw new Error(result.error || "Could not save the plan.");
      open("");
      setSaved({ day, label: general ? "General Team shift saved." : "Station staffing saved." });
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
    {saved && <div className="event-station-planner__notice" role="status">{saved.label} <button type="button" onClick={() => onStaffing(saved.day)}>View Staffing</button></div>}
    {mode && <form ref={formRef} onSubmit={save} className="event-station-planner__form">
      <h4>{general ? "General Team shift" : fixedProject ? `Add shift · ${fixedProject.title}` : "Add Station & Staffing"}</h4>
      <p>{general ? "For people covering the whole event, such as organizers or entrance ushers." : "Choose a Project Resource, then set the roles and number of people needed for this shift."}</p>
      {!general && !fixedProject && <>
        {loadingError && <p role="alert">{loadingError} <button type="button" onClick={() => reload(v => v + 1)}>Retry</button></p>}
        <label>Project Resource<select value={selected} disabled={saving || !catalogue} required onChange={e => {
          const id = e.target.value; setSelected(id);
          setQuantity(String(Math.max(1, catalogue.find(row => row.id === id)?.defaultQuantity || 1))); setCost("0");
        }}><option value="">{catalogue ? "Choose a project" : "Loading projects…"}</option>{catalogue?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        {catalogue?.length === 0 && <p>No active Project Resources in Event Components.</p>}
        {existing ? <p>This station is already in the event. Saving adds a shift without duplicating the project or cost.</p> : <div className="event-station-planner__grid">
          <label>Project quantity<input type="number" min="1" max="100000" step="1" required value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
          <label>Working cost (EGP)<input type="number" min="0" max="100000000" step=".01" required value={cost} onChange={e => setCost(e.target.value)} /></label>
        </div>}
      </>}
      <label>Event day<input type="date" required value={day} min={from} max={to} onChange={e => setDay(e.target.value)} /></label>
      <div className="event-station-planner__grid">
        <label>Shift start (Cairo)<input type="time" required value={start} onChange={e => setStart(e.target.value)} /></label>
        <label>Shift end (Cairo)<input type="time" required value={end} onChange={e => setEnd(e.target.value)} /></label>
      </div>
      <fieldset><legend>People required</legend><div className="event-station-planner__grid">
        {STAFFING_ROLES.filter(role => !general || role.id !== "instructor").map(role => <label key={role.id}>{role.label}<input type="number" min="0" max="100" step="1" inputMode="numeric" value={counts[role.id] ?? ""} placeholder="0" onChange={e => setCounts(prev => ({ ...prev, [role.id]: e.target.value }))} /></label>)}
      </div></fieldset>
      {!general && needsPassword && <label>Admin password<input type="password" required autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} /></label>}
      {error && <p className="event-station-planner__error" role="alert">{error}</p>}
      <div className="event-station-planner__actions">
        <button type="submit" className="event-station-planner__primary" disabled={saving || (!general && !catalogue && !fixedProject)}>{saving ? "Saving…" : general ? "Save General Team" : fixedProject ? "Save shift" : "Save Station"}</button>
        <button type="button" disabled={saving} onClick={() => open("")}>Cancel</button>
      </div>
    </form>}
  </section>;
}
