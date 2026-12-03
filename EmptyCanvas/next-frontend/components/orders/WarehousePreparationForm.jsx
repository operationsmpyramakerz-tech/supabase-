"use client";
import { useState } from "react";
import ClassicOrderIcon from "./ClassicOrderIcon";
import { safeHandoffComponentUrl } from "../../lib/handoff-order-component-metadata.mjs";
import { preparationQuantities } from "../../lib/warehouse-preparation-policy.mjs";

const fmt = n => String(Math.round((Number(n) || 0) * 1e6) / 1e6);

function ComponentLinkIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 13a4.5 4.5 0 0 0 6.8.7l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.7 1.7"/>
    <path d="M14 11a4.5 4.5 0 0 0-6.8-.7l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.7-1.7"/>
  </svg>;
}

export default function WarehousePreparationForm({ order, busy, error, onCancel, onConfirm }) {
  const [draft, setDraft] = useState({});
  const [search, setSearch] = useState("");
  const items = order.items.filter(item => Number(item.toPrepareQty) > 0);
  const values = preparationQuantities(items, draft);
  const selected = items.filter(item => Number(draft[item.id]) > 0).length;
  const all = items.length > 0 && items.every(item => Number(draft[item.id]) === Number(item.toPrepareQty));
  const query = search.trim().toLowerCase();
  const filtered = items.filter(item => [item.name, item.idCode].some(value => String(value ?? "").toLowerCase().includes(query)));
  const setQty = (id, value) => setDraft(previous => ({ ...previous, [id]: value }));

  return <form className="oh-preparation-form" onSubmit={event => {
    event.preventDefault();
    if (!busy && values && selected) onConfirm(order, values);
  }}>
    <div className="oh-preparation-heading"><strong>Prepare components</strong></div>
    <div className="oh-preparation-scroll">
      <div className="oh-preparation-search-wrap">
        <ClassicOrderIcon name="search"/>
        <input type="search" className="co-submodal-input oh-preparation-search" value={search}
          onChange={event => setSearch(event.target.value)} placeholder="Search components" aria-label="Search components"
          disabled={busy} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}/>
      </div>
      <div className="oh-preparation-summary">
        <div><strong>Components</strong><span>{selected} of {items.length} selected</span></div>
        <label className="oh-prepare-all">
          <input type="checkbox" checked={all} disabled={busy || !items.length}
            onChange={event => setDraft(event.target.checked ? Object.fromEntries(items.map(item => [item.id, fmt(item.toPrepareQty)])) : {})}/>
          <ClassicOrderIcon name="check-circle"/>
          <span>Prepare all</span>
        </label>
      </div>
      <div className="oh-preparation-list">{filtered.map(item => {
        const limit = Number(item.toPrepareQty);
        const requested = item.requestedQty == null || item.requestedQty === "" ? limit : Number(item.requestedQty);
        const url = safeHandoffComponentUrl(item.url);
        const code = String(item.idCode ?? "").trim();
        const checked = Number(draft[item.id]) > 0;
        return <div key={item.id} className="oh-preparation-row" data-selected={checked}>
          <label className="oh-preparation-check">
            <input type="checkbox" checked={checked} disabled={busy}
              onChange={event => setQty(item.id, event.target.checked ? fmt(limit) : "")}
              aria-label={`Select ${item.name} for preparation`}/>
            <span className="oh-preparation-checkmark" aria-hidden="true"><ClassicOrderIcon name="check"/></span>
          </label>
          <div className="oh-preparation-name">
            <div className="oh-preparation-name-line">
              <strong>{item.name}</strong>
              {url
                ? <a className="oh-preparation-link" href={url} target="_blank" rel="noopener noreferrer"
                    title="Open component link" aria-label={`Open link for ${item.name}`}><ComponentLinkIcon/></a>
                : <button type="button" className="oh-preparation-link" disabled
                    title="No link is saved for this component" aria-label={`No saved link for ${item.name}`}><ComponentLinkIcon/></button>}
            </div>
            <small className="oh-preparation-code">Code: {code || "—"}</small>
          </div>
          <div className="oh-preparation-qty">
            <div className="oh-preparation-required" title={limit < requested ? `${fmt(limit)} still to prepare` : undefined}>
              <span>Required</span><strong>{fmt(Number.isFinite(requested) ? Math.abs(requested) : limit)}</strong>
            </div>
            <label className="oh-preparation-available" data-invalid={Number(draft[item.id]) > limit || Number(draft[item.id]) < 0}>
              <span>Available</span>
              <input type="number" min="0" max={limit} step="any" inputMode="decimal"
                value={draft[item.id] ?? ""} disabled={busy} onChange={event => setQty(item.id, event.target.value)}
                placeholder="0" aria-label={`Available quantity for ${item.name}`}/>
            </label>
          </div>
        </div>;
      })}{!filtered.length ? <p>No components found.</p> : null}</div>
      {!values ? <p className="oh-error" role="alert">Enter a valid quantity within the remaining balance (up to 6 decimal places).</p> : null}
    </div>
    <footer className="oh-action-footer oh-preparation-actions">
      {error ? <p className="oh-error" role="alert">{error}</p> : null}
      <div>
        <button type="button" className="oh-cancel" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className="oh-primary" disabled={busy || !values || !selected}>{busy ? "Saving…" : "Confirm ready"}</button>
      </div>
    </footer>
  </form>;
}
