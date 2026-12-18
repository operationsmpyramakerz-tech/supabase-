"use client";

import { useEffect, useRef, useState } from "react";
import EventIcon from "./EventIcon";

export default function EventStationPlanner({ event, needsPassword, refreshDetails, onAgenda, selectedDay }) {
  const [mode, setMode] = useState("");
  const [catalogue, setCatalogue] = useState(null);
  const [loadVersion, reload] = useState(0);
  const [loadingError, setLoadingError] = useState("");
  const [selected, setSelected] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [cost, setCost] = useState("0");
  const from = String(event.eventStartDate || "").slice(0, 10);
  const [day, setDay] = useState(from);
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null);
  const formRef = useRef(null);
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
    setMode(next);setSelected("");setQuantity("1");setCost("0");
    setDay(selectedDay || from);setPassword("");setError("");setSaved(null);
    if (next) requestAnimationFrame(() => formRef.current?.scrollIntoView({ block:"nearest" }));
  }

  async function save(e) {
    e.preventDefault();
    if (saving) return;
    setError("");
    const payload = { componentId:selected,quantity:Number(quantity),workingCost:Number(cost) };
    try {
      if (!selected || existing.has(selected)) throw new Error("Choose a new Project Resource.");
      setSaving(true);
      const res = await fetch(`/next/api/events/${encodeURIComponent(event.id)}/staffing`, {
        method:"POST", headers:{ "Content-Type":"application/json" },
        body:JSON.stringify({ day,action:"station-add",payload,
          ...(needsPassword ? {authorizationPassword:password} : {}) }),
      });
      const result = await res.json();
      if (!res.ok || !result.ok) throw new Error(result.error || "Could not save the station.");
      open("");
      setSaved({ day });
      void refreshDetails?.(day);
    } catch (e) { setError(e.message || "Could not save the station."); }
    finally { setSaving(false); }
  }

  if (!from) return null;
  return <section className="event-station-planner" aria-label="Station planning">
    <div className="event-station-planner__actions">
      <button type="button" className="event-station-planner__primary" disabled={saving} aria-expanded={mode === "station"} onClick={() => open(mode === "station" ? "" : "station")}><EventIcon name="plus-circle" /> Add Station</button>
    </div>
    {saved && <div className="event-station-planner__notice" role="status">Station added. <button type="button" onClick={() => onAgenda(saved.day)}>Open Agenda</button></div>}
    {mode && <form ref={formRef} onSubmit={save} className="event-station-planner__form">
      <h4>Add Station</h4>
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
      {error && <p className="event-station-planner__error" role="alert">{error}</p>}
      <div className="event-station-planner__actions">
        <button type="submit" className="event-station-planner__primary" disabled={saving || !selected}>{saving ? "Saving…" : "Save Station"}</button>
        <button type="button" disabled={saving} onClick={() => open("")}>Cancel</button>
      </div>
    </form>}
  </section>;
}
