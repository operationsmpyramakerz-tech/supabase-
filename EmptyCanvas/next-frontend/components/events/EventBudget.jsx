"use client";

import { useEffect, useRef, useState } from "react";
import { BUDGET_CATEGORIES, budgetAmount, budgetTotals, MAX_BUDGET_LINES } from "../../lib/event-budget.mjs";
import EventIcon from "./EventIcon";

const blank = { category:"", name:"", planned:"", actual:"" };
function asForm(line) {
  return { ...line, planned:(line.planned / 100).toFixed(2), actual:line.actual === null ? "" : (line.actual / 100).toFixed(2) };
}
function money(value) { return value === null ? "Not entered" : `EGP ${budgetAmount(value)}`; }
async function getJson(response) {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) throw new Error(body?.error || "Could not load or save the budget.");
  return body;
}

export default function EventBudget({event}) {
  const url = `/next/api/events/${encodeURIComponent(event.id)}/budget`;
  const [data,setData] = useState(null);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [version,reload] = useState(0);
  const [draft,setDraft] = useState(null);
  const [remove,setRemove] = useState(null);
  const [busy,setBusy] = useState(false);
  const formRef = useRef(null);
  const lines = data?.lines || [];
  const totals = budgetTotals(lines);
  const balance = totals.planned - totals.actual;

  useEffect(() => {
    const controller = new AbortController();
    fetch(url,{cache:"no-store",signal:controller.signal}).then(getJson).then(result => {
      if (!controller.signal.aborted) setData(result);
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  },[url,version]);

  function edit(index) {
    setRemove(null);
    setNotice("");
    setError("");
    setDraft({index,line:index < 0 ? blank : asForm(lines[index])});
    requestAnimationFrame(() => formRef.current?.scrollIntoView({block:"nearest"}));
  }
  function update(field,value) {
    setDraft(d => ({...d,line:{...d.line,[field]:value}}));
  }
  async function save(deleting=false) {
    if (!data?.canEdit || busy) return;
    const next = lines.map(asForm);
    if (deleting) next.splice(remove,1);
    else if (draft.index < 0) next.push(draft.line);
    else next[draft.index] = draft.line;
    setBusy(true);setError("");setNotice("");
    try {
      const result = await fetch(url,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({revision:data.revision,lines:next})});
      setData(await getJson(result));
      setDraft(null);setRemove(null);
      setNotice(deleting ? "Budget item removed." : "Budget item saved.");
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function report() {
    if (busy) return;
    setBusy(true);setError("");
    try {
      const response = await fetch(`${url}?format=pdf`,{cache:"no-store"});
      if (!response.ok) await getJson(response);
      if (!response.headers.get("content-type")?.includes("application/pdf")) throw new Error("Could not download the budget PDF.");
      const href = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = href;
      link.download = `${String(event.eventCode || "event").replace(/[^a-z0-9_-]/gi,"") || "event"}-budget.pdf`;
      document.body.appendChild(link);link.click();link.remove();
      setTimeout(() => URL.revokeObjectURL(href),30000);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  function reset() {
    setError("");setNotice("");setData(null);setDraft(null);setRemove(null);reload(v => v + 1);
  }

  return <div className="event-budget">
    {!data && !error && <p role="status">Loading budget…</p>}
    {data && <>
      <div className="event-budget-summary">
        <div><span>Planned budget</span><strong>{money(totals.planned)}</strong></div>
        <div><span>Recorded spend</span><strong>{totals.recorded ? money(totals.actual) : "Not entered"}</strong><small>{totals.recorded} of {lines.length} items recorded</small></div>
        <div><span>Planned − recorded</span><strong className={balance < 0 ? "event-budget-over" : ""}>{totals.recorded ? money(balance) : "—"}</strong></div>
      </div>
      <div className="event-budget-actions">
        {data.canEdit && <button type="button" className="event-budget-primary" disabled={busy || !!draft || remove !== null || lines.length >= MAX_BUDGET_LINES}
          onClick={() => edit(-1)}><EventIcon name="plus-circle" /> Add budget item</button>}
        {data.canExport && <button type="button" disabled={busy || !lines.length || !!draft || remove !== null}
          onClick={report}><EventIcon name="download" /> Download PDF</button>}
      </div>
      <p className="event-budget-note">Amounts are in EGP. Record each cost once. This budget is separate from Staffing payouts and accounting records.</p>
      {draft && <form className="event-budget-form" ref={formRef} onSubmit={e => { e.preventDefault(); void save(); }}>
        <strong>{draft.index < 0 ? "Add budget item" : "Edit budget item"}</strong>
        <label>Category<select value={draft.line.category} onChange={e => update("category",e.target.value)} required>
          <option value="">Choose category</option>
          {Object.entries(BUDGET_CATEGORIES).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Item name<input autoComplete="off" value={draft.line.name} onChange={e => update("name",e.target.value)} maxLength={120} required dir="auto"/></label>
        <div className="event-budget-amounts">
          <label>Planned (EGP)<input value={draft.line.planned} onChange={e => update("planned",e.target.value)} type="number" inputMode="decimal" min="0" max="99999999.99" step="0.01" required/></label>
          <label>Actual (EGP)<input value={draft.line.actual} onChange={e => update("actual",e.target.value)} type="number" inputMode="decimal" min="0" max="99999999.99" step="0.01" placeholder="Optional"/></label>
        </div>
        <div className="event-budget-actions">
          <button type="button" disabled={busy} onClick={() => {setDraft(null);setError("");}}>Cancel</button>
          <button type="submit" className="event-budget-primary" disabled={busy}>{busy ? "Saving…" : "Save item"}</button>
        </div>
      </form>}
      {!draft && !lines.length && <p className="event-budget-empty">No budget items yet.</p>}
      {!!lines.length && <ul className="event-budget-list">{lines.map((line,index) =>
        <li key={index}>
          <small>{BUDGET_CATEGORIES[line.category]}</small>
          <strong dir="auto">{line.name}</strong>
          <div className="event-budget-amounts">
            <div><span>Planned</span><b>{money(line.planned)}</b></div>
            <div><span>Actual</span><b>{money(line.actual)}</b></div>
          </div>
          {data.canEdit && (remove === index ? <div className="event-budget-actions" role="group" aria-label="Confirm budget item removal">
            <button type="button" disabled={busy} onClick={() => {setRemove(null);setError("");}}>Keep item</button>
            <button type="button" className="event-budget-danger" disabled={busy} onClick={() => save(true)}>Confirm removal</button>
          </div> : <div className="event-budget-actions">
            <button type="button" disabled={busy || !!draft || remove !== null} onClick={() => edit(index)}><EventIcon name="edit-3" /> Edit</button>
            <button type="button" disabled={busy || !!draft || remove !== null} onClick={() => {setRemove(index);setNotice("");setError("");}}><EventIcon name="trash-2" /> Remove</button>
          </div>)}
        </li>)}</ul>}
    </>}
    {notice && <p className="event-budget-note" role="status">{notice}</p>}
    {error && <div className="event-budget-error" role="alert">{error} <button type="button" disabled={busy} onClick={reset}>Reload budget</button></div>}
  </div>;
}
