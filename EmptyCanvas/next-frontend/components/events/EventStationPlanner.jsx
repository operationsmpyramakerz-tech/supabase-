"use client";

import { useEffect, useId, useRef, useState } from "react";
import EventIcon from "./EventIcon";
import EventStaffingSheet from "./EventStaffingSheet";

function projectPhoto(row) {
  for (const value of [row?.photoUrl, ...(Array.isArray(row?.photoUrls) ? row.photoUrls : [])]) {
    try {
      const url = new URL(String(value || ""));
      if (["http:", "https:"].includes(url.protocol)) return url.href;
    } catch {}
  }
  return "";
}

function ProjectPhoto({ row }) {
  const src = projectPhoto(row);
  const [failed, setFailed] = useState("");
  return <span className="station-project-photo" aria-hidden="true">
    {src && failed !== src ? <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} /> : <EventIcon name="box" />}
  </span>;
}

function StationProjectPicker({ choices, selected, disabled, loading, onChange }) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef(null);
  const trigger = useRef(null);
  const panel = useRef(null);
  const panelId = useId();
  const value = choices?.find(row => row.id === selected);
  const filtered = (choices || []).filter(row =>
    String(row.name || "").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  function close(restoreFocus = false) {
    setExpanded(false);setQuery("");
    if (restoreFocus) trigger.current?.focus({preventScroll:true});
  }
  useEffect(() => {
    if (!expanded) return;
    const outside = e => { if (!root.current?.contains(e.target)) close(); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded]);
  useEffect(() => {
    if (disabled) close();
  }, [disabled]);
  useEffect(() => {
    if (!expanded) return;
    const id = requestAnimationFrame(() => panel.current?.scrollIntoView({block:"nearest"}));
    return () => cancelAnimationFrame(id);
  }, [expanded]);
  return <div className="station-project-picker" ref={root} onKeyDown={e => {
    if (e.key === "Escape" && expanded) { e.preventDefault();e.stopPropagation();close(true); }
    if (e.key === "Enter" && e.target.tagName === "INPUT") e.preventDefault();
  }}>
    <span className="station-project-label">Project Resource</span>
    <button type="button" ref={trigger} className="station-project-trigger"
      aria-label={`Project Resource: ${value?.name || "Choose a project"}`}
      aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
      disabled={disabled} onClick={() => { if (expanded) close(); else setExpanded(true); }}>
      {value ? <ProjectPhoto key={value.id} row={value}/> : <span className="station-project-placeholder"><EventIcon name="box"/></span>}
      <span className="station-project-name">{value?.name || (loading ? "Loading projects…" : "Choose a project")}</span>
      <EventIcon name="chevron-down" className="station-project-chevron"/>
    </button>
    {expanded && <div className="station-project-panel" id={panelId} ref={panel}>
      <div className="station-project-search">
        <EventIcon name="search"/>
        <input type="search" aria-label="Search projects" placeholder="Search projects" value={query}
          onChange={e => setQuery(e.target.value)} />
        {query && <button type="button" aria-label="Clear search" onClick={() => setQuery("")}><EventIcon name="x"/></button>}
      </div>
      <div className="station-project-options" role="group" aria-label="Available projects">
        {filtered.map(row => <button type="button" className="station-project-option"
          aria-pressed={row.id === selected} key={row.id} onClick={() => { onChange(row);close(true); }}>
          <ProjectPhoto row={row}/><span className="station-project-name">{row.name}</span>
        </button>)}
        {!filtered.length && <p role="status">{choices?.length ? "No matching projects." : "No available projects."}</p>}
      </div>
    </div>}
  </div>;
}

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
      <button type="button" className="event-station-planner__primary" disabled={saving} aria-haspopup="dialog" onClick={() => open("station")}><span aria-hidden="true">+</span> Add Station</button>
    </div>
    {saved && <div className="event-station-planner__notice" role="status">Station added. <button type="button" onClick={() => onAgenda(saved.day)}>Open Agenda</button></div>}
    {mode && <EventStaffingSheet title="Add Station" icon="box" busy={saving} closeLabel="Close add station" onClose={() => open("")}>
    <form onSubmit={save} className="event-station-planner event-station-planner__form event-station-sheet-form">
      {loadingError && <p role="alert">{loadingError} <button type="button" onClick={() => reload(v => v + 1)}>Retry</button></p>}
      <StationProjectPicker choices={choices} selected={selected} disabled={saving || !catalogue || !choices?.length}
        loading={!catalogue && !loadingError} onChange={row => {
          setSelected(row.id);
          setQuantity(String(Math.max(1,row.defaultQuantity || 1)));setCost("0");
        }}/>
      {choices?.length === 0 && <p>No other active Project Resources are available.</p>}
      <div className="event-station-planner__grid">
        <label>Project quantity<input type="number" min="1" max="100000" step="1" required disabled={saving} value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
        <label>Working cost (EGP)<input type="number" min="0" max="100000000" step=".01" required disabled={saving} value={cost} onChange={e => setCost(e.target.value)} /></label>
      </div>
      {needsPassword && <label>Admin password<input type="password" required disabled={saving} autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} /></label>}
      {error && <p className="event-station-planner__error" role="alert">{error}</p>}
      <div className="event-station-planner__actions event-station-sheet-actions">
        <button type="button" disabled={saving} onClick={() => open("")}>Cancel</button>
        <button type="submit" className="event-station-planner__primary" disabled={saving || !selected}>{saving ? "Saving…" : "Save Station"}</button>
      </div>
    </form></EventStaffingSheet>}
  </section>;
}
