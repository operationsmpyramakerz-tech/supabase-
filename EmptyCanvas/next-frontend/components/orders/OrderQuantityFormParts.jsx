"use client";

import ClassicOrderIcon from "./ClassicOrderIcon";
import { safeHandoffComponentUrl } from "../../lib/handoff-order-component-metadata.mjs";

function ComponentLinkIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 13a4.5 4.5 0 0 0 6.8.7l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.7 1.7"/>
    <path d="M14 11a4.5 4.5 0 0 0-6.8-.7l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.7-1.7"/>
  </svg>;
}

export function OrderQuantitySearch({value, onChange, disabled}) {
  return <div className="oh-preparation-search-wrap">
    <ClassicOrderIcon name="search"/>
    <input type="search" className="co-submodal-input oh-preparation-search" value={value}
      onChange={event => onChange(event.target.value)} placeholder="Search components" aria-label="Search components"
      disabled={disabled} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}/>
  </div>;
}

export function OrderQuantitySummary({selected, total, checked, disabled, onChange, label}) {
  return <div className="oh-preparation-summary">
    <div><strong>Components</strong><span aria-live="polite">{selected} of {total} selected</span></div>
    <label className="oh-prepare-all">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)}/>
      <ClassicOrderIcon name="check-circle"/>
      <span>{label}</span>
    </label>
  </div>;
}

export function OrderQuantityRow({
  name, code, url, checked, selected = checked, disabled, onToggle, checkboxLabel, adjacentAction, pricingNote,
  limitLabel, limitDisplay, inputLabel, inputAriaLabel, value, limit, invalid, onValueChange,
}) {
  const componentUrl = safeHandoffComponentUrl(url);
  return <div className="oh-preparation-row" data-selected={selected}>
    <label className="oh-preparation-check">
      <input type="checkbox" checked={checked} disabled={disabled}
        onChange={event => onToggle(event.target.checked)} aria-label={checkboxLabel}/>
      <span className="oh-preparation-checkmark" aria-hidden="true"><ClassicOrderIcon name="check"/></span>
    </label>
    <div className="oh-preparation-name">
      <div className="oh-preparation-name-line">
        <strong>{name}</strong>
        {componentUrl
          ? <a className="oh-preparation-link" href={componentUrl} target="_blank" rel="noopener noreferrer"
              title="Open component link" aria-label={`Open link for ${name}`}><ComponentLinkIcon/></a>
          : <button type="button" className="oh-preparation-link" disabled
              title="No link is saved for this component" aria-label={`No saved link for ${name}`}><ComponentLinkIcon/></button>}
        {adjacentAction}
      </div>
      {pricingNote ? <small className="oh-preparation-code">{pricingNote}</small> : null}
      <small className="oh-preparation-code">Code: {code || "—"}</small>
    </div>
    <div className="oh-preparation-qty">
      <div className="oh-preparation-required"><span>{limitLabel}</span><strong>{limitDisplay}</strong></div>
      <label className="oh-preparation-available" data-invalid={invalid}>
        <span>{inputLabel}</span>
        <input type="number" min="0" max={limit} step="any" inputMode="decimal" value={value}
          disabled={disabled} onChange={event => onValueChange(event.target.value)} placeholder="0" aria-label={inputAriaLabel}/>
      </label>
    </div>
  </div>;
}

export function OrderQuantityFooter({error, busy, disabled, onCancel, submitLabel, busyLabel}) {
  return <footer className="oh-action-footer oh-preparation-actions">
    {error ? <p className="oh-error" role="alert">{error}</p> : null}
    <div>
      <button type="button" className="oh-cancel" disabled={busy} onClick={onCancel}>Cancel</button>
      <button type="submit" className="oh-primary" disabled={busy || disabled}>{busy ? busyLabel : submitLabel}</button>
    </div>
  </footer>;
}
