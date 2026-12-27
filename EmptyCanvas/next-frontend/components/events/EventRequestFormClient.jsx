"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { navigateWithinApp } from "../../lib/client-navigation";
import EventIcon from "./EventIcon";
import { OTHER_EVENT_OPTION, OTHER_GOVERNORATE_OPTION, eventGovernorateValue, validateEventCreation } from "../../lib/event-create-required.mjs";
import { GOVERNORATES } from "../../lib/event-team-form-fields.mjs";
import { featureAllowed } from "../../lib/feature-permissions-registry";

const EVENT_FORM_STEPS = ["Event Details", "Projects & Activities", "Logistics", "Review & Submit"];

const STANDARD_EVENT_TYPES = [
  { code: "tech_day", label: "Tech Day", isCustom: false },
  { code: "seminar", label: "Seminar", isCustom: false },
  { code: "steam_fair", label: "STEAM Fair", isCustom: false },
  { code: "competition", label: "Competition", isCustom: false },
  { code: "exhibition", label: "Exhibition", isCustom: false },
];

const EVENT_TYPE_META = {
  tech_day: { icon: "cpu", meta: "Hands-on technology day" },
  seminar: { icon: "mic", meta: "Talks, sessions, and presentations" },
  steam_fair: { icon: "layers", meta: "STEAM showcase and activity fair" },
  competition: { icon: "award", meta: "Challenge or judged competition" },
  exhibition: { icon: "image", meta: "Showcase or exhibition" },
};

function text(value) {
  return String(value ?? "").trim();
}

function lower(value) {
  return text(value).toLowerCase();
}

function token(value) {
  return lower(value).replace(/[^a-z0-9]+/g, "");
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function money(value) {
  return new Intl.NumberFormat("en-EG", {
    style: "currency",
    currency: "EGP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(number(value));
}

function safeHttpUrl(value) {
  const raw = text(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function isGoogleMapsUrl(value) {
  const safe = safeHttpUrl(value);
  if (!safe) return false;
  try {
    const url = new URL(safe);
    const host = lower(url.hostname).replace(/^www\./, "");
    const path = String(url.pathname || "");
    const isGoogle = /(^|\.)google\.[a-z.]+$/i.test(host);
    return host === "maps.app.goo.gl"
      || (host === "goo.gl" && /^\/maps(?:\/|$)/i.test(path))
      || (isGoogle && (host === "maps.google.com" || /^\/maps(?:\/|$)/i.test(path) || /(?:^|[?&])(?:q|query|ll|destination|origin|place_id)=/i.test(url.search)));
  } catch {
    return false;
  }
}

function toDateTimeLocal(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function startDateValue(value) {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "";
  return `${raw}T09:00`;
}

function toIso(value) {
  const raw = text(value);
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function dateKey(value) {
  const raw = text(value);
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(raw) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)) return raw.slice(0, 10);
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function makeKey(prefix = "row") {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeTypes(value) {
  const merged = [];
  const seen = new Set();
  for (const item of Array.isArray(value) ? value : []) {
    const code = text(item?.code);
    const label = text(item?.label);
    if (!code || !label || item?.isActive === false || seen.has(code)) continue;
    seen.add(code);
    merged.push({ code, label, isCustom: !!item?.isCustom || /^custom_/i.test(code) });
  }
  return merged;
}

function pageAccessLevel(account) {
  const builtInAdmin = token(account?.name) === "admin" || token(account?.position).includes("admin");
  if (builtInAdmin) return "admin";
  const wanted = new Set(["eventrequests", "eventsrequests", "events", "eventsrequestsnew", "eventsnew", "eventsrequestscreate"]);
  const rank = { view: 1, edit: 2, admin: 3 };
  let best = "";
  for (const entry of Array.isArray(account?.pageAccess?.pages) ? account.pageAccess.pages : []) {
    const candidates = [entry?.pageName, entry?.pageKey, entry?.routePath, ...(Array.isArray(entry?.aliases) ? entry.aliases : [])]
      .map(token)
      .filter(Boolean);
    if (!candidates.some((candidate) => wanted.has(candidate) || candidate === "eventsrequests")) continue;
    const level = lower(entry?.accessLevel || entry?.access_level);
    if ((rank[level] || 0) > (rank[best] || 0)) best = level;
  }
  if (best) return best;
  const allowed = (Array.isArray(account?.allowedPages) ? account.allowedPages : []).map(token);
  return allowed.some((item) => item === "eventrequests" || item === "events") ? "edit" : "view";
}

function apiError(body, fallback) {
  return text(body?.error || body?.message) || fallback;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  if (response.status === 401) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    throw new Error("Your session has expired.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.ok === false) throw new Error(apiError(body, "The request failed."));
  return body;
}

function initialForm(event, initialStartDate) {
  if (!event) {
    return {
      eventName: "",
      eventType: "tech_day",
      eventStartDate: startDateValue(initialStartDate),
      eventEndDate: "",
      expectedAttendees: "",
      organizationName: "",
      contactPerson: "",
      contactPhone: "",
      contactEmail: "",
      audience: "",
      venueName: "",
      venueType: "",
      governorate: "",
      locationUrl: "",
      venueSetupTime: "",
      requiresPower: false,
      requiresInternet: false,
      requiresSoundSystem: false,
      venueNotes: "",
    };
  }
  return {
    eventName: text(event.eventName),
    eventType: text(event.eventType) || "tech_day",
    eventStartDate: toDateTimeLocal(event.eventStartDate),
    eventEndDate: toDateTimeLocal(event.eventEndDate),
    expectedAttendees: event.expectedAttendees || "",
    organizationName: text(event.organizationName),
    contactPerson: text(event.contactPerson),
    contactPhone: text(event.contactPhone),
    contactEmail: text(event.contactEmail),
    audience: text(event.audience),
    venueName: text(event.venueName),
    venueType: text(event.venueType),
    governorate: text(event.governorate),
    locationUrl: text(event.locationUrl),
    venueSetupTime: toDateTimeLocal(event.venueSetupTime),
    requiresPower: !!event.requiresPower,
    requiresInternet: !!event.requiresInternet,
    requiresSoundSystem: !!event.requiresSoundSystem,
    venueNotes: text(event.venueNotes),
  };
}

function componentUnitCost(component) {
  if (!component) return 0;
  const operating = number(component.operatingCost);
  const rental = lower(component.ownershipType) === "external_rental" ? number(component.rentalCost) : 0;
  return operating + rental;
}

function componentTotal(component, quantity) {
  return componentUnitCost(component) * number(quantity);
}

function Toast({ toast, onClose }) {
  if (!toast) return null;
  return (
    <div className={`next-toast next-toast--${toast.type || "info"}`} role="status">
      <span>{toast.type === "success" ? "✓" : toast.type === "error" ? "!" : "i"}</span>
      <div><strong>{toast.title || "Events"}</strong><small>{toast.message}</small></div>
      <button type="button" onClick={onClose} aria-label="Close">×</button>
    </div>
  );
}

function Field({ label, required, wide, field, invalidField, children }) {
  return (
    <div data-event-field={field} className={`events-field next-event-form-field${wide ? " events-field--wide is-wide" : ""}${field && invalidField === field ? " event-field-invalid" : ""}`}>
      <span>{label}{required ? <em>*</em> : null}</span>
      {children}
    </div>
  );
}

function ModernSelect({ value, onChange, options = [], placeholder = "Select", disabled = false, searchable = false, ariaLabel = "Select option", variant = "", onManage, manageLabel = "Edit", selectedLabel = "", customInput = null }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef(null);
  const customRef = useRef(null);
  const normalized = useMemo(() => options.map((option) => typeof option === "string"
    ? { value: option, label: option, icon: "", meta: "" }
    : {
        value: text(option?.value),
        label: text(option?.label) || text(option?.value),
        icon: text(option?.icon),
        meta: text(option?.meta),
        special: !!option?.special,
      }), [options]);
  const selected = normalized.find((option) => text(option.value) === text(value));
  const editingCustom = !!(customInput && selected?.special);
  const filtered = useMemo(() => {
    const needle = lower(query);
    if (!needle) return normalized;
    return normalized.filter((option) => option.special || lower(option.label).includes(needle));
  }, [normalized, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return undefined;
    }
    function closeFromOutside(event) {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    }
    function closeFromEscape(event) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", closeFromOutside);
    document.addEventListener("keydown", closeFromEscape);
    return () => {
      document.removeEventListener("mousedown", closeFromOutside);
      document.removeEventListener("keydown", closeFromEscape);
    };
  }, [open]);

  useEffect(() => {
    if (open && editingCustom) customRef.current?.focus();
  }, [open, editingCustom]);

  function renderCustomInput() {
    return <input ref={customRef} className="event-inline-other-input" aria-label={customInput.label}
      required value={customInput.value} maxLength={customInput.maxLength}
      placeholder={customInput.placeholder} disabled={disabled}
      onChange={event => customInput.onChange(event.target.value)}
      onKeyDown={event => {
        if (event.key === "Enter") {
          event.preventDefault();
          setOpen(false);
        }
      }}/>;
  }

  return (
    <div ref={rootRef} className={`events-modern-select next-event-modern-select${variant ? ` next-event-modern-select--${variant}` : ""}${open ? " is-open" : ""}${disabled ? " is-disabled" : ""}`}>
      {editingCustom && !open ? <div className="events-modern-select__trigger event-inline-other-trigger">
        <span className="next-event-select-trigger-icon"><EventIcon name={selected.icon || "plus-circle"} /></span>
        {renderCustomInput()}
        <button type="button" className="next-event-select-chevron event-inline-other-toggle" aria-label={ariaLabel} aria-haspopup="true" aria-expanded={false} disabled={disabled} onClick={() => setOpen(true)}><EventIcon name="chevron-down"/></button>
      </div> : <button type="button" className="events-modern-select__trigger" aria-label={ariaLabel} aria-haspopup={onManage || (editingCustom && open) ? "true" : "listbox"} aria-expanded={open} disabled={disabled} onClick={() => setOpen((current) => !current)}>
        <span className={`next-event-select-trigger-copy${selected ? "" : " is-placeholder"}`}>
          {(selected?.icon || variant === "governorate") ? <span className="next-event-select-trigger-icon"><EventIcon name={selected?.icon || "map-pin"} /></span> : null}
          <span>
            <strong>{(editingCustom && text(customInput.value)) || selectedLabel || selected?.label || placeholder}</strong>
            {selected?.meta ? <small>{selected.meta}</small> : null}
          </span>
        </span>
        <span className="next-event-select-chevron" aria-hidden="true"><EventIcon name="chevron-down" /></span>
      </button>}
      <div className="events-modern-select__menu next-event-modern-select__menu" hidden={!open}>
        {searchable && open ? <div className="next-event-select-search"><EventIcon name="search" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search…" aria-label={`Search ${ariaLabel}`} autoFocus /></div> : null}
        <div className="next-event-select-options" role={onManage || editingCustom ? "group" : "listbox"}>
          {filtered.length ? filtered.map((option) => (
            <div key={option.value || option.label} className={option.special ? "event-special-option" : onManage ? "event-type-option-row" : "event-type-plain-option"}>
            {open && editingCustom && option.special ? <div className="events-modern-select__option is-selected event-inline-other-row">
              <span className="next-event-select-option-icon"><EventIcon name={option.icon || "plus-circle"}/></span>
              {renderCustomInput()}
              <button type="button" className="event-inline-other-done" aria-label={`Use ${customInput.label}`} onClick={() => setOpen(false)}><EventIcon name="check"/></button>
            </div> : <button type="button" role={onManage || editingCustom ? undefined : "option"} aria-selected={onManage || editingCustom ? undefined : text(option.value) === text(value)} aria-pressed={onManage || editingCustom ? text(option.value) === text(value) : undefined} className={`events-modern-select__option${text(option.value) === text(value) ? " is-selected" : ""}`} onClick={() => { onChange(option.value); if (option.special && customInput) { setQuery(""); } else setOpen(false); }}>
              {option.icon ? <span className="next-event-select-option-icon"><EventIcon name={option.icon} /></span> : null}
              <span className="next-event-select-option-copy"><strong>{option.label}</strong>{option.meta ? <small>{option.meta}</small> : null}</span>
              {text(option.value) === text(value) ? <span className="next-event-select-option-check"><EventIcon name="check" /></span> : null}
            </button>}
            {onManage && !option.special ? <button type="button" className="event-type-option-manage" aria-label={`${manageLabel} ${option.label}`} title={`${manageLabel} ${option.label}`} onClick={() => { setOpen(false); onManage(option); }}><EventIcon name={manageLabel === "Delete" ? "trash-2" : "edit-3"} /></button> : null}
            </div>
          )) : <div className="next-event-select-empty">No matching options</div>}
        </div>
      </div>
    </div>
  );
}

function FormSection({ number: sectionNumber, icon, title, description = "", action, backHref = "", children }) {
  return (
    <section className="events-form-section next-event-form-section">
      <header className="events-form-section__heading next-event-form-section__heading">
        <div className="next-event-form-section__lead">
          {backHref ? (
            <a className="next-event-section-back" href={backHref} aria-label="Back to Calendar" title="Back to Calendar">
              <EventIcon name="chevron-left" />
            </a>
          ) : null}
          <div className="next-event-form-section__title">
            <span className="events-section-icon next-event-form-section__icon"><EventIcon name={icon} /></span>
            <div className="next-event-form-section__copy">
              <h2>{title}</h2>
              {description ? <p>{description}</p> : null}
            </div>
          </div>
        </div>
        {action ? <div className="next-event-section-action">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

function EmptyRows({ label }) {
  return <div className="events-empty-repeat next-event-form-empty"><EventIcon name="plus-circle" /><div><strong>No {label} added yet</strong><small>Add the first item when it is needed.</small></div></div>;
}

function projectPhoto(component) {
  const candidates = Array.isArray(component?.photoUrls) ? component.photoUrls : [component?.photoUrl];
  return candidates.map(safeHttpUrl).find(Boolean) || "";
}

const COMPONENT_PICKER_META = Object.freeze({
  project: {
    eyebrow: "Project library",
    title: "Select Projects",
    description: "Choose one or more Project Resources from Event Components.",
    search: "Search projects…",
    badge: "Project Resource",
    icon: "cpu",
    singular: "Project",
    plural: "Projects",
    empty: "No projects found",
    category: "project",
    theme: { accent: "#2563eb", accent2: "#0ea5e9", soft: "#eff6ff", surface: "#f8fbff", border: "rgba(37,99,235,.24)", text: "#1d4ed8" },
  },
  marketing: {
    eyebrow: "Material library",
    title: "Select Materials",
    description: "Choose one or more Marketing Materials from Event Components.",
    search: "Search materials…",
    badge: "Marketing Material",
    icon: "image",
    singular: "Material",
    plural: "Materials",
    empty: "No materials found",
    category: "marketing_material",
    theme: { accent: "#ea580c", accent2: "#f59e0b", soft: "#fff7ed", surface: "#fffbf5", border: "rgba(234,88,12,.24)", text: "#c2410c" },
  },
  venue: {
    eyebrow: "Venue library",
    title: "Select Venue Requirements",
    description: "Choose one or more Venue Equipment items from Event Components.",
    search: "Search venue requirements…",
    badge: "Venue Equipment",
    icon: "tool",
    singular: "Requirement",
    plural: "Requirements",
    empty: "No venue requirements found",
    category: "venue_equipment",
    theme: { accent: "#059669", accent2: "#14b8a6", soft: "#ecfdf5", surface: "#f5fffb", border: "rgba(5,150,105,.24)", text: "#047857" },
  },
});

function ComponentPicker({ kind = "project", components, alreadySelected = [], onClose, onConfirm }) {
  const meta = COMPONENT_PICKER_META[kind] || COMPONENT_PICKER_META.project;
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const existing = useMemo(() => new Set((Array.isArray(alreadySelected) ? alreadySelected : []).map(text).filter(Boolean)), [alreadySelected]);
  const visible = useMemo(() => {
    const needle = lower(query);
    return (Array.isArray(components) ? components : []).filter((component) => {
      if (component?.isActive === false || text(component?.category) !== meta.category) return false;
      if (!needle) return true;
      return [component?.name, component?.description, component?.ownershipType].some((value) => lower(value).includes(needle));
    });
  }, [components, query, meta.category]);

  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function toggle(componentId) {
    const id = text(componentId);
    if (!id || existing.has(id)) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const selectedCount = selectedIds.size;
  const categoryStyle = {
    "--event-cat-accent": meta.theme.accent,
    "--event-cat-accent-2": meta.theme.accent2,
    "--event-cat-soft": meta.theme.soft,
    "--event-cat-surface": meta.theme.surface,
    "--event-cat-border": meta.theme.border,
    "--event-cat-text": meta.theme.text,
  };

  return (
    <div className="events-modal-overlay next-modal-layer next-event-project-picker-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className={`next-event-project-picker next-event-project-picker--${kind}`} role="dialog" aria-modal="true" aria-label={meta.title}>
        <header className="next-event-project-picker__head">
          <div>
            <span>{meta.eyebrow}</span>
            <h2>{meta.title}</h2>
            <p>{meta.description}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={`Close ${meta.title.toLowerCase()}`}>×</button>
        </header>

        <div className="next-event-project-picker__toolbar">
          <label className="next-event-project-picker__search">
            <EventIcon name="search" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={meta.search} autoFocus />
          </label>
          <span className="next-event-project-picker__count">{selectedCount} selected</span>
        </div>

        <div className="next-event-project-picker__grid">
          {visible.map((component) => {
            const id = text(component?.id);
            const isSelected = selectedIds.has(id);
            const isExisting = existing.has(id);
            const photo = projectPhoto(component);
            const external = lower(component?.ownershipType) === "external_rental";
            const unit = componentUnitCost(component);
            return (
              <article className={`events-component-card next-event-project-choice${isSelected ? " is-selected" : ""}${isExisting ? " is-existing" : ""}`} style={categoryStyle} key={id || component?.name}>
                <button
                  type="button"
                  className="next-event-project-choice__pick"
                  onClick={() => toggle(id)}
                  disabled={isExisting}
                  aria-pressed={isSelected}
                  aria-label={`${isExisting ? "Already added" : isSelected ? "Unselect" : "Select"} ${component?.name || meta.singular.toLowerCase()}`}
                >
                  <div className="events-component-card__top">
                    <span className="events-component-badge"><EventIcon name={meta.icon} />{meta.badge}</span>
                    <span className={`next-event-project-choice__state${isExisting ? " is-existing" : isSelected ? " is-selected" : ""}`}>
                      {isExisting ? "Added" : isSelected ? "Selected" : "Select"}
                    </span>
                  </div>
                  <div className="events-component-card__photo">
                    {photo ? <img src={photo} alt="" loading="lazy" /> : <EventIcon name="box" />}
                  </div>
                  <div className="events-component-card__body">
                    <h3 title={component?.name || ""}>{component?.name || `Untitled ${meta.singular.toLowerCase()}`}</h3>
                    <p>{text(component?.description) || "No description added yet."}</p>
                  </div>
                  <div className="events-component-card__meta">
                    <div><span>Source type</span><strong>{external ? "External Rental" : "Company Owned"}</strong></div>
                    <div><span>Default qty.</span><strong>{component?.defaultQuantity ?? 1}</strong></div>
                  </div>
                  <div className="events-component-card__cost">
                    <div><span>Event cost / unit</span><strong>{money(unit)}</strong></div>
                    <div className="events-component-card__cost-breakdown"><span>Operating {money(number(component?.operatingCost))}</span></div>
                  </div>
                </button>
              </article>
            );
          })}
          {!visible.length ? <div className="next-event-project-picker__empty"><EventIcon name="search" /><strong>{meta.empty}</strong><span>Try another search term.</span></div> : null}
        </div>

        <footer className="next-event-project-picker__footer">
          <button type="button" className="events-secondary-btn secondary-button" onClick={onClose}>Cancel</button>
          <button type="button" className="events-primary-btn primary-button" disabled={!selectedCount} onClick={() => onConfirm(Array.from(selectedIds))}>
            {selectedCount ? `Add ${selectedCount} ${selectedCount === 1 ? meta.singular : meta.plural}` : `Select ${meta.plural}`}
          </button>
        </footer>
      </section>
    </div>
  );
}

export default function EventRequestFormClient({
  account,
  initialTypes = null,
  initialComponents = [],
  initialEvents = [],
  initialRates = [],
  initialCanEditRates = false,
  initialEvent = null,
  initialStartDate = "",
  initialStep = 0,
  creationStatus = "pending",
  bootstrapWarnings = [],
  sheet = null,
}) {
  const accessLevel = useMemo(() => pageAccessLevel(account), [account]);
  const editingId = text(initialEvent?.id);
  const basicOnly = !editingId;
  const visibleSteps = basicOnly ? [0, 3] : [0, 1, 2, 3];
  const [selectedCreationStatus, setSelectedCreationStatus] = useState(creationStatus);
  const createConfirmed = !editingId && selectedCreationStatus === "confirmed";
  const viewOnly = accessLevel === "view" && !(createConfirmed && featureAllowed(account, "events.requests.create_confirmed"));
  const canManageTypes = accessLevel !== "view" && featureAllowed(account, "events.requests.create_type");
  const canEditTypes = accessLevel !== "view" && featureAllowed(account, "events.requests.edit_type");
  const canDeleteTypes = accessLevel !== "view" && featureAllowed(account, "events.requests.delete_type");
  const [form, setForm] = useState(() => {
    const value = initialForm(initialEvent, initialStartDate);
    if (!editingId && !normalizeTypes(initialTypes).some(item => item.code === value.eventType)) value.eventType = "";
    return value;
  });
  const [step, setStep] = useState(initialStep);
  const stepIndex = visibleSteps.indexOf(step);
  const wizardHeadingRef = useRef(null);
  const dialogRef = useRef(null);
  const scrollRef = useRef(null);
  const [types, setTypes] = useState(() => normalizeTypes(initialTypes));
  const [typesReady, setTypesReady] = useState(Array.isArray(initialTypes));
  const [typesLoadError, setTypesLoadError] = useState("");
  const [typeReload, setTypeReload] = useState(0);
  const [typeEditor, setTypeEditor] = useState(null);
  const [typeEditError, setTypeEditError] = useState("");
  const [confirmTypeDelete, setConfirmTypeDelete] = useState(false);
  const originalTypeLabel = text(initialEvent?.eventTypeCustom) || STANDARD_EVENT_TYPES.find(item => item.code === initialEvent?.eventType)?.label || text(initialEvent?.eventType);
  const historicalType = !!editingId && form.eventType === text(initialEvent?.eventType);
  const [customTypeName, setCustomTypeName] = useState("");
  const [customGovernorate, setCustomGovernorate] = useState("");
  const [invalidField, setInvalidField] = useState("");
  const customTypeOpen = form.eventType === OTHER_EVENT_OPTION;
  const selectedTypeLabel = customTypeOpen ? text(customTypeName) : historicalType ? originalTypeLabel : types.find(item => item.code === form.eventType)?.label || "";
  const governorateLabel = eventGovernorateValue(form.governorate, customGovernorate);
  function applyTypeList(items, { chooseDefault = false } = {}) {
    if (!Array.isArray(items)) throw new Error("Event type catalogue could not be loaded.");
    const next = normalizeTypes(items);
    setTypes(next);
    setTypesReady(true);
    setTypesLoadError("");
    setForm(current => {
      if (editingId && current.eventType === text(initialEvent?.eventType)) return current;
      if (next.some(item => item.code === current.eventType) || (canManageTypes && current.eventType === OTHER_EVENT_OPTION)) return current;
      return {...current,eventType:chooseDefault && next.some(item => item.code === "tech_day") ? "tech_day" : ""};
    });
    return next;
  }
  const [components, setComponents] = useState(() => (Array.isArray(initialComponents) ? initialComponents : []).filter((item) => item?.isActive !== false));
  const [scheduledEvents, setScheduledEvents] = useState(() => Array.isArray(initialEvents) ? initialEvents : []);
  const [rates, setRates] = useState(() => Array.isArray(initialRates) ? initialRates : []);
  const [projects, setProjects] = useState(() => {
    const projectCatalog = (Array.isArray(initialComponents) ? initialComponents : []).filter((item) => item?.isActive !== false && text(item?.category) === "project");
    return (Array.isArray(initialEvent?.projects) ? initialEvent.projects : []).filter(item => item?.plannedStation !== true).map((item, index) => {
      const matched = projectCatalog.find((component) => text(component.id) === text(item.componentId))
        || projectCatalog.find((component) => lower(component.name) === lower(item.title));
      return {
        key: `project-initial-${index}`,
        componentId: text(matched?.id || item.componentId),
        quantity: item.quantity ?? matched?.defaultQuantity ?? 1,
        workingCost: item.workingCost ?? item.working_cost ?? 0,
        description: text(item.description || item.notes),
      };
    });
  });
  const [marketing, setMarketing] = useState(() => (Array.isArray(initialEvent?.marketingMaterials) ? initialEvent.marketingMaterials : []).map((item, index) => ({
    key: `marketing-initial-${index}`, componentId: text(item.componentId), quantity: item.quantity ?? 1, notes: text(item.notes),
  })));
  const [venueRequirements, setVenueRequirements] = useState(() => (Array.isArray(initialEvent?.venueRequirements) ? initialEvent.venueRequirements : []).map((item, index) => ({
    key: `venue-initial-${index}`, componentId: text(item.componentId), quantity: item.quantity ?? 1, notes: text(item.notes),
  })));
  const [componentPickerKind, setComponentPickerKind] = useState("");
  const [savingType, setSavingType] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState(null);
  const [showRateAuth, setShowRateAuth] = useState(false);
  const [ratePassword, setRatePassword] = useState("");
  const [rateAuthError, setRateAuthError] = useState("");
  const [authorizingRates, setAuthorizingRates] = useState(false);
  const [showRates, setShowRates] = useState(false);
  const [ratesDraft, setRatesDraft] = useState([]);
  const [ratesError, setRatesError] = useState("");
  const [savingRates, setSavingRates] = useState(false);
  const [ratesAuthorized, setRatesAuthorized] = useState(!!initialCanEditRates || accessLevel === "admin");
  const [ratesAuthorizationToken, setRatesAuthorizationToken] = useState("");

  const inSheet = !!sheet;
  useEffect(() => {
    if (!inSheet) return;
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, [inSheet]);
  useEffect(() => {
    if (!inSheet && typeReload === 0) return;
    const controller = new AbortController();
    setTypesReady(false);
    setTypesLoadError("");
    requestJson("/next/api/events/types?_fresh=1", { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) applyTypeList(result?.types, {chooseDefault:true});
      })
      .catch(error => { if (!controller.signal.aborted) setTypesLoadError(error?.message || "Could not load event types."); });
    return () => controller.abort();
  }, [inSheet, typeReload]);

  useEffect(() => {
    if (!invalidField || step !== 0 || !basicOnly) return;
    const frame = requestAnimationFrame(() => {
      const fields = scrollRef.current?.querySelectorAll(`[data-event-field="${invalidField}"]`);
      const field = fields?.[fields.length - 1];
      field?.scrollIntoView({block:"center",behavior:"smooth"});
      (field?.querySelector(".event-inline-other-input") || field?.querySelector("input,textarea,button"))?.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, [invalidField, step, basicOnly]);

  const projectComponents = useMemo(() => components.filter((item) => text(item.category) === "project"), [components]);
  const marketingComponents = useMemo(() => components.filter((item) => text(item.category) === "marketing_material"), [components]);
  const venueComponents = useMemo(() => components.filter((item) => text(item.category) === "venue_equipment"), [components]);
  const selectedRate = useMemo(() => rates.find((rate) => rate?.isActive !== false && lower(rate.areaName) === lower(form.governorate)) || null, [rates, form.governorate]);

  const conflicts = useMemo(() => {
    const selectedStart = dateKey(form.eventStartDate);
    if (!selectedStart) return [];
    const endCandidate = dateKey(form.eventEndDate);
    const selectedEnd = endCandidate && endCandidate >= selectedStart ? endCandidate : selectedStart;
    return scheduledEvents.filter((event) => {
      if (editingId && text(event?.id) === editingId) return false;
      if (lower(event?.status) === "cancelled") return false;
      const eventStart = dateKey(event?.eventStartDate);
      const eventEnd = dateKey(event?.eventEndDate) || eventStart;
      return eventStart && eventEnd && eventStart <= selectedEnd && eventEnd >= selectedStart;
    });
  }, [scheduledEvents, form.eventStartDate, form.eventEndDate, editingId]);

  const workingCost = useMemo(() => {
    const projectCost = projects.reduce((sum, item) => sum + number(item.workingCost), 0) + (initialEvent?.projects || []).filter(item => item?.plannedStation === true).reduce((sum, item) => sum + number(item.workingCost), 0);
    const marketingCost = marketing.reduce((sum, item) => sum + componentTotal(components.find((component) => text(component.id) === text(item.componentId)), item.quantity), 0);
    const venueCost = venueRequirements.reduce((sum, item) => sum + componentTotal(components.find((component) => text(component.id) === text(item.componentId)), item.quantity), 0);
    return projectCost + marketingCost + venueCost;
  }, [projects, marketing, venueRequirements, components, initialEvent]);
  const transportCost = selectedRate && isGoogleMapsUrl(form.locationUrl) ? number(selectedRate.transportCost) * 2 : 0;
  const totalCost = workingCost + transportCost;

  function notify(type, title, message) {
    setToast({ type, title, message });
    window.setTimeout(() => setToast((current) => current?.message === message ? null : current), 5000);
  }

  function updateField(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
    if (error) setError("");
    if (invalidField === name) setInvalidField("");
  }

  function addProject() {
    if (viewOnly) return notify("info", "View access", "Your account can review this form but cannot change it.");
    if (!projectComponents.length) return notify("info", "Project catalogue", "There are no active Project Resource components.");
    setComponentPickerKind("project");
  }

  function addSelectedProjects(componentIds) {
    const wanted = new Set((Array.isArray(componentIds) ? componentIds : []).map(text).filter(Boolean));
    if (!wanted.size) return;
    setProjects((current) => {
      const existing = new Set(current.map((item) => text(item.componentId)).filter(Boolean));
      const additions = projectComponents
        .filter((component) => wanted.has(text(component.id)) && !existing.has(text(component.id)))
        .map((component) => {
          const quantity = component?.defaultQuantity ?? 1;
          return {
            key: makeKey("project"),
            componentId: text(component.id),
            quantity,
            workingCost: componentTotal(component, quantity),
            description: "",
          };
        });
      return [...current, ...additions];
    });
    setComponentPickerKind("");
  }

  function updateProject(key, patch) {
    setProjects((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item));
  }

  function selectProject(key, componentId) {
    const component = components.find((item) => text(item.id) === text(componentId));
    const quantity = component?.defaultQuantity ?? 1;
    updateProject(key, {
      componentId,
      quantity,
      workingCost: component ? componentTotal(component, quantity) : 0,
    });
  }

  function addComponentRow(kind) {
    if (viewOnly) return notify("info", "View access", "Your account can review this form but cannot change it.");
    const source = kind === "marketing" ? marketingComponents : venueComponents;
    if (!source.length) return notify("info", "Event Components", `There are no active ${kind === "marketing" ? "Marketing Material" : "Venue Equipment"} components.`);
    setComponentPickerKind(kind);
  }

  function addSelectedComponents(kind, componentIds) {
    const source = kind === "marketing" ? marketingComponents : venueComponents;
    const setter = kind === "marketing" ? setMarketing : setVenueRequirements;
    const wanted = new Set((Array.isArray(componentIds) ? componentIds : []).map(text).filter(Boolean));
    if (!wanted.size) return;
    setter((current) => {
      const existing = new Set(current.map((item) => text(item.componentId)).filter(Boolean));
      const additions = source
        .filter((component) => wanted.has(text(component.id)) && !existing.has(text(component.id)))
        .map((component) => ({
          key: makeKey(kind),
          componentId: text(component.id),
          quantity: component?.defaultQuantity ?? 1,
          notes: "",
        }));
      return [...current, ...additions];
    });
    setComponentPickerKind("");
  }

  function updateComponentRow(kind, key, patch) {
    const setter = kind === "marketing" ? setMarketing : setVenueRequirements;
    setter((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item));
  }

  function selectComponent(kind, key, componentId) {
    const component = components.find((item) => text(item.id) === text(componentId));
    updateComponentRow(kind, key, { componentId, quantity: component?.defaultQuantity ?? 1 });
  }

  // Other is a draft selection until Save Event. The existing permission-
  // guarded catalogue action creates/reuses the type before the event write.
  async function saveCustomType() {
    if (!canManageTypes || !typesReady || savingType) throw new Error("You do not have permission to add an event type.");
    const label = text(customTypeName);
    if (!label) throw new Error("Enter a name for the new event type.");
    const result = await requestJson("/next/api/events/mutations-direct", {
      method: "POST",
      body: JSON.stringify({ action: "create-type", label }),
    });
    const code = text(result?.type?.code);
    const next = applyTypeList(result?.types);
    if (!code || !next.some(item => item.code === code)) throw new Error("The new event type was not saved. Please retry.");
    updateField("eventType", code);
    setCustomTypeName("");
    return code;
  }

  function openTypeEditor(option) {
    if (!typesReady || savingType || (!canEditTypes && !canDeleteTypes)) return;
    setTypeEditor({code:option.value, originalLabel:option.label, label:option.label});
    setConfirmTypeDelete(false);
    setTypeEditError("");
  }

  async function saveTypeChange(remove = false) {
    if (!typeEditor || savingType || (remove ? !canDeleteTypes || !confirmTypeDelete : !canEditTypes)) return;
    if (!remove && !text(typeEditor.label)) return setTypeEditError("Enter an event type name.");
    setSavingType(true);
    setTypeEditError("");
    try {
      const payload = await requestJson("/next/api/events/mutations-direct", {
        method:"POST",
        body:JSON.stringify({action:remove?"delete-type":"edit-type",code:typeEditor.code,expectedLabel:typeEditor.originalLabel,label:typeEditor.label}),
      });
      applyTypeList(payload?.types);
      setTypeEditor(null);
      setConfirmTypeDelete(false);
      notify("success","Event Type",remove?"Event type removed from the list.":"Event type updated.");
    } catch (error) {
      setTypeEditError(error?.message || "Could not update event type.");
    } finally { setSavingType(false); }
  }

  async function refreshReferenceData() {
    setRefreshing(true);
    try {
      const [typePayload, componentPayload, eventPayload, ratePayload] = await Promise.all([
        requestJson(`/next/api/events/types?_ts=${Date.now()}`),
        requestJson(`/next/api/events/components?activeOnly=1&_ts=${Date.now()}`),
        requestJson(`/next/api/events?_ts=${Date.now()}`),
        requestJson(`/next/api/events/governorate-rates?includeInactive=0&_ts=${Date.now()}`),
      ]);
      applyTypeList(typePayload?.types);
      setComponents(Array.isArray(componentPayload?.components) ? componentPayload.components : []);
      setScheduledEvents(Array.isArray(eventPayload?.events) ? eventPayload.events : []);
      setRates(Array.isArray(ratePayload?.rates) ? ratePayload.rates : []);
      setRatesAuthorized(!!ratePayload?.canEdit || accessLevel === "admin");
      notify("success", "Events", "The component catalogue, schedule, and rates were refreshed.");
    } catch (refreshError) {
      notify("error", "Refresh failed", refreshError?.message || "Could not refresh event data.");
    } finally {
      setRefreshing(false);
    }
  }

  function validateStep(index) {
    if (index === 0) {
      if (!basicOnly && (!text(form.eventName) || !text(form.organizationName) || !text(form.eventStartDate))) return "Enter the event name, organization and start date.";
      if (!typesReady) return "Wait for the event types to load.";
      if (customTypeOpen && (!canManageTypes || !text(customTypeName))) { setInvalidField("eventType"); return "Enter a new event type."; }
      if (!text(form.eventType) || (!customTypeOpen && !historicalType && !types.some(item => item.code === form.eventType))) { setInvalidField("eventType"); return "Choose an event type."; }
      if (basicOnly) {
        const issue = validateEventCreation({...form, eventType:customTypeOpen ? customTypeName : form.eventType, governorate:governorateLabel}, isGoogleMapsUrl);
        if (issue) { setInvalidField(issue.field); return issue.message; }
      }
      if (basicOnly && text(form.locationUrl) && (!isGoogleMapsUrl(form.locationUrl) || safeHttpUrl(form.locationUrl).length > 1000)) return "Enter a valid Google Maps location link.";
      const start = new Date(form.eventStartDate);
      const end = form.eventEndDate ? new Date(form.eventEndDate) : null;
      if (Number.isNaN(start.getTime()) || (end && Number.isNaN(end.getTime()))) return "Enter valid event date and time values.";
      if (end && end.getTime() < start.getTime()) return "End date and time cannot be before the start date and time.";
    }
    if (index === 2) {
      if (initialEvent?.transportDeferred) {
        return text(form.locationUrl) && !isGoogleMapsUrl(form.locationUrl) ? "Enter a valid Google Maps location link." : "";
      }
      if (!text(form.governorate) || !text(form.locationUrl)) return "Enter the governorate and Google Maps location.";
      if (!isGoogleMapsUrl(form.locationUrl)) return "Google Maps / Location URL must be a valid Google Maps link.";
      if (!selectedRate) return "Transport cost for the selected governorate or area is not configured.";
    }
    return "";
  }

  function goToStep(index, message = "") {
    if (submitting) return;
    setStep(index);
    setError(message);
    if (!message) setInvalidField("");
    // Scroll the actual app scroll container, not just the window.
    requestAnimationFrame(() => {
      if (inSheet) scrollRef.current?.scrollTo({ top: 0 });
      else wizardHeadingRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      wizardHeadingRef.current?.focus({ preventScroll: true });
    });
  }

  function payload(eventTypeCode = form.eventType) {
    return {
      eventName: text(form.eventName),
      eventType: text(eventTypeCode),
      eventTypeCustom: "", // Server resolves the catalogue label; the form cannot create a type implicitly.
      eventStartDate: toIso(form.eventStartDate),
      eventEndDate: toIso(form.eventEndDate),
      expectedAttendees: number(form.expectedAttendees),
      organizationName: text(form.organizationName),
      contactPerson: text(form.contactPerson),
      contactPhone: text(form.contactPhone),
      contactEmail: text(form.contactEmail),
      audience: text(form.audience),
      projects: projects.map((item) => {
        const component = components.find((entry) => text(entry.id) === text(item.componentId));
        return {
          componentId: text(item.componentId),
          title: text(component?.name),
          quantity: number(item.quantity),
          workingCost: number(item.workingCost),
          description: text(item.description),
        };
      }).filter((item) => item.componentId && item.title),
      marketingMaterials: marketing.map((item) => componentPayload(item)).filter((item) => item.componentId && item.name),
      venueRequirements: venueRequirements.map((item) => componentPayload(item)).filter((item) => item.componentId && item.name),
      venueName: text(form.venueName),
      venueType: text(form.venueType),
      governorate: governorateLabel,
      locationUrl: text(form.locationUrl),
      venueSetupTime: toIso(form.venueSetupTime),
      requiresPower: !!form.requiresPower,
      requiresInternet: !!form.requiresInternet,
      requiresSoundSystem: !!form.requiresSoundSystem,
      venueNotes: text(form.venueNotes),
    };
  }

  function componentPayload(item) {
    const component = components.find((entry) => text(entry.id) === text(item.componentId));
    const quantity = number(item.quantity);
    const operatingCost = number(component?.operatingCost);
    const rentalCost = lower(component?.ownershipType) === "external_rental" ? number(component?.rentalCost) : 0;
    const unitCost = operatingCost + rentalCost;
    return {
      componentId: text(item.componentId),
      name: text(component?.name),
      quantity,
      notes: text(item.notes),
      ownershipType: text(component?.ownershipType) || "company_owned",
      operatingCost,
      rentalCost,
      unitCost,
      totalCost: unitCost * quantity,
      linkUrl: safeHttpUrl(component?.linkUrl),
      photoUrl: safeHttpUrl(component?.photoUrl),
    };
  }

  async function submit(event) {
    event.preventDefault();
    if (submitting) return;
    if (stepIndex < visibleSteps.length - 1) {
      const validationError = viewOnly ? "" : validateStep(step);
      if (validationError) { setError(validationError); if (basicOnly) navigator.vibrate?.(80); return; }
      goToStep(visibleSteps[stepIndex + 1]);
      return;
    }
    if (viewOnly) return notify("info", "View access", "Your account can review this form but cannot submit changes.");
    for (const index of (basicOnly ? [0] : [0, 2])) {
      const validationError = validateStep(index);
      if (validationError) { goToStep(index, validationError); return; }
    }
    setError("");
    setSubmitting(true);
    try {
      const eventTypeCode = customTypeOpen ? await saveCustomType() : form.eventType;
      const saved = await requestJson("/next/api/events/mutations-direct", {
        method: "POST",
        body: JSON.stringify({
          action: editingId ? "update-event" : "create-event",
          eventId: editingId || "",
          ...(!editingId ? { creationStatus: createConfirmed ? "confirmed" : "pending", basicOnly: true } : {}),
          payload: payload(eventTypeCode),
        }),
      });
      notify("success", "Events", editingId ? "Event request updated successfully." : createConfirmed ? "Confirmed event created successfully." : "Event request submitted successfully.");
      const id = text(saved?.event?.id);
      if (sheet) sheet.onCreated(saved?.event);
      else navigateWithinApp(id ? `/next/events-calendar?event=${encodeURIComponent(id)}${basicOnly ? "&tab=projects" : ""}` : "/next/events-calendar");
    } catch (submitError) {
      setError(submitError?.message || "Could not save the event request.");
      setSubmitting(false);
    }
  }

  async function openRateEditor() {
    if (viewOnly) return notify("info", "View access", "Your account cannot edit transport rates.");
    if (ratesAuthorized || accessLevel === "admin") {
      try {
        const payloadData = await requestJson(`/next/api/events/governorate-rates?includeInactive=1&_ts=${Date.now()}`);
        setRatesDraft((Array.isArray(payloadData?.rates) ? payloadData.rates : []).map((rate, index) => ({ ...rate, key: text(rate.id) || makeKey(`rate-${index}`) })));
      } catch {
        setRatesDraft(rates.map((rate, index) => ({ ...rate, key: text(rate.id) || makeKey(`rate-${index}`) })));
      }
      setRatesError("");
      setShowRates(true);
      return;
    }
    setRatePassword("");
    setRateAuthError("");
    setShowRateAuth(true);
  }

  async function authorizeRateEditor(event) {
    event.preventDefault();
    const password = text(ratePassword);
    if (!password) return setRateAuthError("Enter the Events Admin password.");
    setAuthorizingRates(true);
    setRateAuthError("");
    try {
      const verified = await requestJson("/next/api/events/admin/verify", {
        method: "POST",
        body: JSON.stringify({ password, intent: "governorate_rates" }),
      });
      setRatesAuthorizationToken(text(verified?.authorizationToken));
      setRatesAuthorized(true);
      setShowRateAuth(false);
      const payloadData = await requestJson(`/next/api/events/governorate-rates?includeInactive=1&_ts=${Date.now()}`);
      setRatesDraft((Array.isArray(payloadData?.rates) ? payloadData.rates : []).map((rate, index) => ({ ...rate, key: text(rate.id) || makeKey(`rate-${index}`) })));
      setShowRates(true);
    } catch (authError) {
      setRateAuthError(authError?.message || "Invalid Admin password.");
    } finally {
      setAuthorizingRates(false);
    }
  }

  function updateRate(key, patch) {
    setRatesDraft((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item));
  }

  async function saveRates(event) {
    event.preventDefault();
    const cleaned = ratesDraft.map((item, index) => ({
      id: text(item.id),
      areaName: text(item.areaName),
      transportCost: number(item.transportCost),
      isActive: item.isActive !== false,
      sortOrder: index + 1,
    })).filter((item) => item.areaName);
    if (!cleaned.length) return setRatesError("Add at least one governorate or area.");
    const seen = new Set();
    for (const item of cleaned) {
      const key = lower(item.areaName).replace(/\s+/g, " ");
      if (seen.has(key)) return setRatesError(`Duplicate governorate or area: ${item.areaName}.`);
      seen.add(key);
    }
    setSavingRates(true);
    setRatesError("");
    try {
      const response = await requestJson("/next/api/events/mutations-direct", {
        method: "POST",
        body: JSON.stringify({
          action: "save-governorate-rates",
          authorizationToken: ratesAuthorizationToken,
          rates: cleaned,
        }),
      });
      const saved = Array.isArray(response?.rates) ? response.rates : cleaned;
      setRates(saved.filter((item) => item?.isActive !== false));
      setRatesAuthorized(accessLevel === "admin");
      if (accessLevel !== "admin") setRatesAuthorizationToken("");
      setShowRates(false);
      notify("success", "Transport rates", "Governorate transport rates were updated.");
    } catch (saveError) {
      setRatesError(saveError?.message || "Could not save governorate transport rates.");
    } finally {
      setSavingRates(false);
    }
  }

  const content = (
    <section className={`events-shell events-shell--form next-event-form-page event-wizard${basicOnly ? " event-wizard--add" : ""}${inSheet ? " event-create-sheet__surface" : ""}`}>
      <Toast toast={toast} onClose={() => setToast(null)} />

      {bootstrapWarnings.length ? <div className="events-stage2k-notice next-event-form-warning">Some optional reference data could not be loaded. Refresh the catalogues before submitting if a list looks incomplete. <button type="button" className="event-wizard-refresh" disabled={refreshing || submitting} onClick={refreshReferenceData}>{refreshing ? "Refreshing…" : "Refresh catalogues"}</button></div> : null}
      {viewOnly ? <div className="events-stage2k-notice is-info next-event-form-warning">Your Event Requests access is View only. You can inspect the form, but submission and catalogue changes are disabled.</div> : null}

      <header className="event-wizard-intro" ref={wizardHeadingRef} tabIndex={-1}>
        <div className="event-wizard-intro-icon"><EventIcon name="calendar" /></div>
        <div><h1 id={inSheet ? "event-create-sheet-title" : undefined}>{inSheet ? "Add Event" : editingId ? "Edit Event Request" : createConfirmed ? "Add Confirmed Event" : "Add New Event"}</h1>{!basicOnly ? <p>Update your event details and resources.</p> : null}</div>
        {inSheet ? <button type="button" className="event-create-sheet__close" aria-label="Close Add Event" disabled={submitting} onClick={sheet.onClose}><EventIcon name="x" /></button>
          : <a href="/next/events-calendar" className="event-wizard-back" aria-label="Back to Events"><EventIcon name="chevron-left" /> <span>Events</span></a>}
      </header>
      <nav className="event-wizard-steps" style={basicOnly ? { gridTemplateColumns: "repeat(2, minmax(0, 1fr))" } : undefined} aria-label="Event request progress">
        {visibleSteps.map((index, displayIndex) => { const label = basicOnly && index === 3 ? "Review & Save" : EVENT_FORM_STEPS[index]; return (
          <button key={label} type="button" className={`event-wizard-step${index === step ? " is-current" : index < step ? " is-done" : ""}`} aria-current={index === step ? "step" : undefined} disabled={index >= step || submitting} onClick={() => goToStep(index)}>
            <span className="event-wizard-step-number">{index < step ? <EventIcon name="check" /> : displayIndex + 1}</span><span>{label}</span>
          </button>
        ); })}
      </nav>
      <form className="next-event-form" ref={scrollRef} onSubmit={submit} noValidate={basicOnly}>
        {step === 0 ? <>
        <FormSection icon="clipboard" title="Basic Information">
          <div className="events-form-grid next-event-form-grid">
            <Field label="Event Name" required wide field="eventName" invalidField={invalidField}><input required={basicOnly} value={form.eventName} onChange={(event) => updateField("eventName", event.target.value)} maxLength={240} placeholder="Example: Green Valley School Tech Day 2026" disabled={viewOnly} /></Field>
            <Field label="Event Type" required field="eventType" invalidField={invalidField}>
              <div className="next-event-type-control">
                <ModernSelect
                  value={form.eventType}
                  onChange={(value) => { setTypeEditor(null); updateField("eventType", value); if (value !== OTHER_EVENT_OPTION) setCustomTypeName(""); }}
                  options={[...types.map((item) => ({
                    value: item.code,
                    label: item.label,
                    icon: EVENT_TYPE_META[item.code]?.icon || "calendar",
                    meta: basicOnly ? "" : EVENT_TYPE_META[item.code]?.meta || "Custom event type",
                  })), ...(canManageTypes ? [{value:OTHER_EVENT_OPTION,label:"Other",icon:"plus-circle",special:true}] : [])]}
                  placeholder={typesReady ? "Select event type" : typesLoadError ? "Types unavailable" : "Loading types…"}
                  selectedLabel={historicalType ? originalTypeLabel : ""}
                  disabled={viewOnly || !typesReady || savingType}
                  onManage={!viewOnly && (canEditTypes || canDeleteTypes) ? openTypeEditor : undefined}
                  manageLabel={canEditTypes ? "Edit" : "Delete"}
                  ariaLabel="Event type"
                  variant="event-type"
                  customInput={{label:"New event type",value:customTypeName,maxLength:80,placeholder:"Enter event type",onChange:value=>{setCustomTypeName(value);setInvalidField("");setError("");}}}
                />

              </div>
            </Field>
            {typesLoadError ? <div className="event-type-load-error is-wide" role="alert">{typesLoadError} <button type="button" onClick={() => setTypeReload(n => n+1)}>Retry</button></div> : null}
            {typeEditor ? <div className="event-type-editor is-wide" aria-label="Manage event type">
              <div className="event-type-editor-head"><strong>{canEditTypes ? "Edit Event Type" : "Delete Event Type"}</strong><button type="button" aria-label="Close type editor" disabled={savingType} onClick={() => setTypeEditor(null)}><EventIcon name="x"/></button></div>
              {confirmTypeDelete ? <p>Remove <strong>{typeEditor.originalLabel}</strong> from the list? Existing events will keep their type.</p> :
              <label><span>Event Type</span><input aria-label="Event type name" value={typeEditor.label} disabled={!canEditTypes || savingType} onChange={event => setTypeEditor(current => ({...current,label:event.target.value}))} maxLength={80}/></label>}
              {typeEditError ? <p role="alert" className="event-type-load-error">{typeEditError}</p> : null}
              <div className="event-type-editor-actions">
                {confirmTypeDelete ? <><button type="button" disabled={savingType} onClick={() => setConfirmTypeDelete(false)}>Cancel</button><button type="button" className="event-type-delete" disabled={savingType} onClick={() => saveTypeChange(true)}>{savingType ? "Deleting…" : "Confirm Delete"}</button></> :
                <>{canDeleteTypes ? <button type="button" className="event-type-delete" disabled={savingType} onClick={() => {setConfirmTypeDelete(true);setTypeEditError("");}}><EventIcon name="trash-2"/> Delete</button> : null}
                {canEditTypes ? <button type="button" className="event-type-save" disabled={savingType} onClick={() => saveTypeChange(false)}>{savingType ? "Saving…" : "Save"}</button> : null}</>}
              </div>
            </div> : null}
            {!basicOnly ? <Field label="Expected Attendees"><input type="number" min="0" step="1" value={form.expectedAttendees} onChange={(event) => updateField("expectedAttendees", event.target.value)} placeholder="0" disabled={viewOnly} /></Field> : null}
            <Field label="Start Date & Time" required field="eventStartDate" invalidField={invalidField}><input required={basicOnly} type="datetime-local" value={form.eventStartDate} onChange={(event) => updateField("eventStartDate", event.target.value)} disabled={viewOnly} /></Field>
            <Field label="End Date & Time" required={basicOnly} field="eventEndDate" invalidField={invalidField}><input required={basicOnly} type="datetime-local" value={form.eventEndDate} onChange={(event) => updateField("eventEndDate", event.target.value)} disabled={viewOnly} /></Field>
            {conflicts.length ? (
              <div className="events-date-conflict next-event-conflict is-wide">
                <span>i</span><div><strong>Schedule notice</strong><p>{conflicts.length} event{conflicts.length === 1 ? " is" : "s are"} already scheduled across the selected date range: {conflicts.slice(0, 3).map((item) => item.eventCode || item.eventName || "Untitled event").join(", ")}.</p></div>
              </div>
            ) : null}
          </div>
        </FormSection>
        <FormSection icon="map-pin" title="Organization & Contacts">
          <div className="events-form-grid next-event-form-grid">
            <Field label="School / Organization" required wide field="organizationName" invalidField={invalidField}><input required={basicOnly} value={form.organizationName} onChange={(event) => updateField("organizationName", event.target.value)} maxLength={240} placeholder="Example: Green Valley International School" disabled={viewOnly} /></Field>
            {basicOnly ? <>
              <Field label="Governorate" required wide field="governorate" invalidField={invalidField}>
                <ModernSelect value={form.governorate} onChange={value => {updateField("governorate",value);if(value!==OTHER_GOVERNORATE_OPTION)setCustomGovernorate("");}}
                  options={[...GOVERNORATES.map(name=>({value:name,label:name,icon:"map-pin"})),{value:OTHER_GOVERNORATE_OPTION,label:"Other",icon:"plus-circle",special:true}]}
                  placeholder="Select governorate" searchable disabled={viewOnly} ariaLabel="Governorate" variant="governorate"
                  customInput={{label:"Governorate name",value:customGovernorate,maxLength:120,placeholder:"Enter governorate",onChange:value=>{setCustomGovernorate(value);setInvalidField("");setError("");}}}/>
              </Field>
            </> : null}
            {basicOnly ? <Field label="Location Link" wide required={basicOnly} field="locationUrl" invalidField={invalidField}><input required={basicOnly} type="url" aria-label="Location Link" value={form.locationUrl} onChange={event => updateField("locationUrl", event.target.value)} maxLength={1000} placeholder="https://maps.app.goo.gl/..." disabled={viewOnly} /></Field> : null}
            <Field label="Contact Person" required={basicOnly} field="contactPerson" invalidField={invalidField}><input required={basicOnly} value={form.contactPerson} onChange={(event) => updateField("contactPerson", event.target.value)} maxLength={160} placeholder="Full name" disabled={viewOnly} /></Field>
            <Field label="Contact Phone" required={basicOnly} field="contactPhone" invalidField={invalidField}><input required={basicOnly} type="tel" value={form.contactPhone} onChange={(event) => updateField("contactPhone", event.target.value)} maxLength={80} placeholder="01xxxxxxxxx" disabled={viewOnly} /></Field>
            <Field label="Contact Email" wide required={basicOnly} field="contactEmail" invalidField={invalidField}><input required={basicOnly} type="email" value={form.contactEmail} onChange={(event) => updateField("contactEmail", event.target.value)} maxLength={200} placeholder="name@school.edu.eg" disabled={viewOnly} /></Field>
          </div>
        </FormSection>
        <FormSection icon="user" title="Target Audience">
          <div className="events-form-grid next-event-form-grid">
            {basicOnly ? <Field label="Expected Attendees" wide required field="expectedAttendees" invalidField={invalidField}><input required type="number" min="0" max="1000000" step="1" value={form.expectedAttendees} onChange={(event) => updateField("expectedAttendees", event.target.value)} placeholder="0" disabled={viewOnly} /></Field> : null}
            <Field label="Audience Profile" wide required={basicOnly} field="audience" invalidField={invalidField}><textarea required={basicOnly} value={form.audience} onChange={(event) => updateField("audience", event.target.value)} rows={4} maxLength={1000} placeholder="Grades, parents, teachers, and expected audience profile…" disabled={viewOnly} /></Field>
          </div>
        </FormSection>

        </> : null}
        {step === 1 ? <>
        <FormSection number="2" icon="cpu" title="Projects" action={<button type="button" className="events-inline-add next-event-inline-add" onClick={addProject} disabled={viewOnly}><EventIcon name="plus-circle" /> Add Project</button>}>
          <div className="events-repeat-list next-event-repeat-list">
            {initialEvent?.projects?.filter(item => item?.plannedStation === true).map(item => <p key={item.componentId}>{item.title} · Manage shift targets in Event Details → Staffing</p>)}
            {!projects.length && !initialEvent?.projects?.some(item => item?.plannedStation === true) ? <EmptyRows label="projects" /> : projects.map((item) => {
              const component = components.find((entry) => text(entry.id) === text(item.componentId));
              return (
                <article className="events-repeat-row events-repeat-row--project next-event-repeat-row next-event-repeat-row--project" key={item.key}>
                  <Field label="Project / Activity"><ModernSelect value={item.componentId} onChange={(value) => selectProject(item.key, value)} options={projectComponents.map((entry) => ({ value: entry.id, label: entry.name }))} placeholder="Select project" searchable disabled={viewOnly} ariaLabel="Project or activity" /></Field>
                  <Field label="Quantity"><input type="number" min="0" step="1" value={item.quantity} onChange={(event) => updateProject(item.key, { quantity: event.target.value })} disabled={viewOnly} /></Field>
                  <Field label="Working Cost"><input type="number" min="0" step="0.01" value={item.workingCost} onChange={(event) => updateProject(item.key, { workingCost: event.target.value })} disabled={viewOnly} /></Field>
                  <Field label="Description / Notes" wide><textarea rows={2} value={item.description} onChange={(event) => updateProject(item.key, { description: event.target.value })} maxLength={1500} disabled={viewOnly} /></Field>
                  <div className="next-event-row-meta"><span>{component ? `${money(componentUnitCost(component))} catalogue unit cost` : "Select a project resource"}</span><button type="button" onClick={() => setProjects((current) => current.filter((row) => row.key !== item.key))} disabled={viewOnly}>Remove</button></div>
                </article>
              );
            })}
          </div>
        </FormSection>

        <ComponentSection
          number="3"
          icon="image"
          title="Marketing Materials"
          kind="marketing"
          rows={marketing}
          source={marketingComponents}
          allComponents={components}
          viewOnly={viewOnly}
          onAdd={() => addComponentRow("marketing")}
          onSelect={(key, value) => selectComponent("marketing", key, value)}
          onUpdate={(key, patch) => updateComponentRow("marketing", key, patch)}
          onRemove={(key) => setMarketing((current) => current.filter((item) => item.key !== key))}
        />

        </> : null}
        {step === 2 ? <>
        <ComponentSection
          number="4"
          icon="tool"
          title="Equipment Requirements"
          kind="venue"
          rows={venueRequirements}
          source={venueComponents}
          allComponents={components}
          viewOnly={viewOnly}
          onAdd={() => addComponentRow("venue")}
          onSelect={(key, value) => selectComponent("venue", key, value)}
          onUpdate={(key, patch) => updateComponentRow("venue", key, patch)}
          onRemove={(key) => setVenueRequirements((current) => current.filter((item) => item.key !== key))}
        />

        <FormSection number="5" icon="map-pin" title="Location & Setup">
          <div className="events-form-grid next-event-form-grid">
            <Field label="Governorate / Area" required={!initialEvent?.transportDeferred}>
              <div className="next-event-governorate-control">
                <ModernSelect value={form.governorate} onChange={(value) => updateField("governorate", value)} options={[...new Set([...GOVERNORATES, ...rates.filter(rate => rate?.isActive !== false && text(rate.areaName)).map(rate => rate.areaName), ...(form.governorate ? [form.governorate] : [])])].map(name => ({ value: name, label: name }))} placeholder="Select governorate" searchable disabled={viewOnly} ariaLabel="Governorate or area" />
                {!viewOnly && featureAllowed(account, "events.requests.governorate_rates") ? <button type="button" onClick={openRateEditor}>Edit rates</button> : null}
              </div>
            </Field>
            <Field label="Location Link" required={!initialEvent?.transportDeferred} wide><input type="url" value={form.locationUrl} onChange={(event) => updateField("locationUrl", event.target.value)} maxLength={1000} placeholder="https://maps.app.goo.gl/..." disabled={viewOnly} /><small className={form.locationUrl && !isGoogleMapsUrl(form.locationUrl) ? "is-error" : ""}>{form.locationUrl && !isGoogleMapsUrl(form.locationUrl) ? "Paste a valid Google Maps link." : "Use the exact Google Maps link for the school or organization."}</small></Field>
            <Field label="Setup Time"><input type="datetime-local" value={form.venueSetupTime} onChange={(event) => updateField("venueSetupTime", event.target.value)} disabled={viewOnly} /></Field>
            <div className="events-checkbox-grid events-field--wide next-event-checkboxes is-wide">
              <label><input type="checkbox" checked={form.requiresPower} onChange={(event) => updateField("requiresPower", event.target.checked)} disabled={viewOnly} /><span>Electricity / power points required</span></label>
              <label><input type="checkbox" checked={form.requiresInternet} onChange={(event) => updateField("requiresInternet", event.target.checked)} disabled={viewOnly} /><span>Internet connection required</span></label>
              <label><input type="checkbox" checked={form.requiresSoundSystem} onChange={(event) => updateField("requiresSoundSystem", event.target.checked)} disabled={viewOnly} /><span>Sound system required</span></label>
            </div>
            <Field label="Logistics Notes" wide><textarea value={form.venueNotes} onChange={(event) => updateField("venueNotes", event.target.value)} rows={5} maxLength={3000} placeholder="Access, setup constraints, parking, security, and special instructions…" disabled={viewOnly} /></Field>
          </div>
        </FormSection>

        </> : null}
        {step === 3 ? <>
        {sheet?.canChooseConfirmed ? <label className="event-create-sheet__confirmed"><input type="checkbox" checked={createConfirmed} onChange={event => setSelectedCreationStatus(event.target.checked ? "confirmed" : "pending")} disabled={submitting} /> <span>Create as confirmed</span></label> : null}
        {!basicOnly ? <div className="event-wizard-review-notice"><EventIcon name="clipboard" /><div><strong>Review your changes</strong><p>Check the event details before saving.</p></div></div> : null}
        {basicOnly ? <>
        <ReviewSection title="Basic Information" icon="clipboard" onEdit={() => goToStep(0)} disabled={submitting}>
          <ReviewFields items={[
            ["Event Name", form.eventName], ["Event Type", selectedTypeLabel || form.eventType],
            ["Start Date & Time", reviewDate(form.eventStartDate)], ["End Date & Time", reviewDate(form.eventEndDate)],
          ]} />
          {conflicts.length ? <div className="event-wizard-review-conflict">Schedule notice: {conflicts.length} event(s) overlap the selected date range.</div> : null}
        </ReviewSection>
        <ReviewSection title="Organization & Contacts" icon="map-pin" onEdit={() => goToStep(0)} disabled={submitting}>
          <ReviewFields items={[
            ["School / Organization", form.organizationName], ["Governorate", governorateLabel], ["Location Link", form.locationUrl],
            ["Contact Person", form.contactPerson], ["Contact Phone", form.contactPhone], ["Contact Email", form.contactEmail],
          ]} />
        </ReviewSection>
        <ReviewSection title="Target Audience" icon="user" onEdit={() => goToStep(0)} disabled={submitting}>
          <ReviewFields items={[["Expected Attendees", form.expectedAttendees], ["Audience Profile", form.audience]]} />
        </ReviewSection>
        </> : <>
        <ReviewSection title="Event Details" icon="calendar" onEdit={() => goToStep(0)} disabled={submitting}>
          <ReviewFields items={[
            ["Event Name", form.eventName], ["Event Type", selectedTypeLabel || form.eventType],
            ["Start Date & Time", reviewDate(form.eventStartDate)], ["End Date & Time", reviewDate(form.eventEndDate)],
            ["Expected Attendees", form.expectedAttendees], ["School / Organization", form.organizationName],
            ["Contact Person", form.contactPerson], ["Contact Phone", form.contactPhone], ["Contact Email", form.contactEmail], ["Target Audience", form.audience],
          ]} />
          {conflicts.length ? <div className="event-wizard-review-conflict">Schedule notice: {conflicts.length} event(s) overlap the selected date range.</div> : null}
        </ReviewSection>
        <ReviewSection title="Projects & Activities" icon="cpu" onEdit={() => goToStep(1)} disabled={submitting}>
          <ReviewItems title="Projects" rows={projects} components={components} project />
          <ReviewItems title="Marketing Materials" rows={marketing} components={components} />
        </ReviewSection>
        <ReviewSection title="Logistics" icon="map-pin" onEdit={() => goToStep(2)} disabled={submitting}>
          <ReviewFields items={[
            ["Governorate / Area", form.governorate],
            ["Location Link", form.locationUrl], ["Setup Time", reviewDate(form.venueSetupTime)],
            ["Electricity", form.requiresPower ? "Required" : "Not required"], ["Internet", form.requiresInternet ? "Required" : "Not required"], ["Sound System", form.requiresSoundSystem ? "Required" : "Not required"], ["Logistics Notes", form.venueNotes],
          ]} />
          <ReviewItems title="Equipment Requirements" rows={venueRequirements} components={components} />
        </ReviewSection>
        <section className="events-cost-summary next-event-cost-summary" aria-label="Event cost summary">
          <article><small>Working Cost</small><strong>{money(workingCost)}</strong><span>Projects, marketing materials, and venue requirements</span></article>
          <article><small>Transport Cost</small><strong>{money(transportCost)}</strong><span>{selectedRate && isGoogleMapsUrl(form.locationUrl) ? `${money(selectedRate.transportCost)} × 2 · ${selectedRate.areaName}` : "Transport not calculated yet"}</span></article>
          <article className="events-cost-summary__total is-total"><small>Total Cost</small><strong>{money(totalCost)}</strong><span>Working cost + round-trip transport</span></article>
        </section>
        </>}

        </> : null}
        {error ? <div className="events-form-error next-event-form-error" role="alert">{error}</div> : null}
        <footer className="event-wizard-actions">
          {inSheet ? <button type="button" className="event-wizard-cancel" onClick={sheet.onClose} disabled={submitting}>Cancel</button>
            : <a href="/next/events-calendar" className="event-wizard-cancel">Cancel</a>}
          <span className="event-wizard-step-count">Step {stepIndex + 1} of {visibleSteps.length}</span>
          <div className="event-wizard-action-buttons">
            <button type="button" className="event-wizard-previous" disabled={step === 0 || submitting} onClick={() => goToStep(visibleSteps[stepIndex - 1])}><EventIcon name="chevron-left" /> Previous</button>
            <button type="submit" className="event-wizard-next" disabled={submitting || (viewOnly && step === 3)}>{step < 3 ? <>Next <EventIcon name="chevron-right" /></> : submitting ? (editingId ? "Updating…" : "Submitting…") : (editingId ? "Update Event" : createConfirmed ? "Create Confirmed Event" : "Save Event")}</button>
          </div>
        </footer>
      </form>

      {componentPickerKind ? (
        <ComponentPicker
          kind={componentPickerKind}
          components={componentPickerKind === "project" ? projectComponents : componentPickerKind === "marketing" ? marketingComponents : venueComponents}
          alreadySelected={(componentPickerKind === "project" ? [...projects, ...(initialEvent?.projects || []).filter(item => item?.plannedStation === true)] : componentPickerKind === "marketing" ? marketing : venueRequirements).map((item) => item.componentId)}
          onClose={() => setComponentPickerKind("")}
          onConfirm={(componentIds) => componentPickerKind === "project" ? addSelectedProjects(componentIds) : addSelectedComponents(componentPickerKind, componentIds)}
        />
      ) : null}

      {showRateAuth ? (
        <div className="events-modal-overlay next-modal-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowRateAuth(false); }}>
          <form className="events-modal events-modal--authorization next-modal next-event-auth-modal" onSubmit={authorizeRateEditor}>
            <header><div><span>Admin authorization</span><h2>Transport settings</h2><p>Enter the Events Admin password to edit governorate transport rates.</p></div><button type="button" onClick={() => setShowRateAuth(false)}>×</button></header>
            <Field label="Admin Password" required><input type="password" value={ratePassword} onChange={(event) => setRatePassword(event.target.value)} autoFocus /></Field>
            {rateAuthError ? <div className="events-form-error next-event-form-error">{rateAuthError}</div> : null}
            <footer><button type="button" className="events-secondary-btn secondary-button" onClick={() => setShowRateAuth(false)}>Cancel</button><button type="submit" className="events-primary-btn primary-button" disabled={authorizingRates}>{authorizingRates ? "Authorizing…" : "Authorize & Continue"}</button></footer>
          </form>
        </div>
      ) : null}

      {showRates ? (
        <div className="events-modal-overlay next-modal-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowRates(false); }}>
          <form className="events-modal events-modal--governorate-rates next-modal next-event-rates-modal" onSubmit={saveRates}>
            <header><div><span>Transport settings</span><h2>Governorate transport rates</h2><p>Set the approximate one-way cost. Event transport is calculated as the selected rate × 2.</p></div><button type="button" onClick={() => setShowRates(false)}>×</button></header>
            <div className="next-event-rates-list">
              {ratesDraft.map((rate) => (
                <article key={rate.key}>
                  <input value={rate.areaName || ""} onChange={(event) => updateRate(rate.key, { areaName: event.target.value })} placeholder="Governorate / Area" maxLength={120} />
                  <input type="number" min="0" step="0.01" value={rate.transportCost ?? 0} onChange={(event) => updateRate(rate.key, { transportCost: event.target.value })} placeholder="Transport Cost" />
                  <label><input type="checkbox" checked={rate.isActive !== false} onChange={(event) => updateRate(rate.key, { isActive: event.target.checked })} /><span>Active</span></label>
                  <button type="button" onClick={() => rate.id ? updateRate(rate.key, { isActive: false }) : setRatesDraft((current) => current.filter((item) => item.key !== rate.key))}>{rate.id ? "Deactivate" : "Remove"}</button>
                </article>
              ))}
            </div>
            <button type="button" className="events-add-governorate-rate next-event-add-rate" onClick={() => setRatesDraft((current) => [...current, { key: makeKey("rate"), id: "", areaName: "", transportCost: 0, isActive: true }])}>＋ Add Governorate / Area</button>
            {ratesError ? <div className="events-form-error next-event-form-error">{ratesError}</div> : null}
            <footer><button type="button" className="events-secondary-btn secondary-button" onClick={() => setShowRates(false)}>Cancel</button><button type="submit" className="events-primary-btn primary-button" disabled={savingRates}>{savingRates ? "Saving…" : "Save Transport Rates"}</button></footer>
          </form>
        </div>
      ) : null}
    </section>
  );

  if (!inSheet) return content;
  return <dialog ref={dialogRef} className="event-create-sheet" aria-labelledby="event-create-sheet-title"
    onCancel={event => { event.preventDefault(); if (!submitting) sheet.onClose(); }}>
    {content}
  </dialog>;
}

function reviewDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "";
}

function ReviewSection({ title, icon, onEdit, disabled, children }) {
  return <FormSection title={title} icon={icon} action={<button type="button" className="events-inline-add next-event-inline-add" onClick={onEdit} disabled={disabled}><EventIcon name="edit-3" /> Edit</button>}><div className="event-wizard-review-body">{children}</div></FormSection>;
}

function ReviewFields({ items }) {
  return <dl className="event-wizard-review-grid">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{text(value) || "—"}</dd></div>)}</dl>;
}

function ReviewItems({ title, rows, components, project = false }) {
  return <div className="event-wizard-review-items"><h3>{title} <span>({rows.length})</span></h3>{rows.length ? rows.map(item => {
    const component = components.find(entry => text(entry.id) === text(item.componentId));
    return <article key={item.key}><div><strong>{component?.name || "Unavailable component"}</strong><small>Qty: {number(item.quantity)}{text(project ? item.description : item.notes) ? ` · ${text(project ? item.description : item.notes)}` : ""}</small></div><b>{money(project ? item.workingCost : componentTotal(component, item.quantity))}</b></article>;
  }) : <p>No items added.</p>}</div>;
}

function ComponentSection({ number: sectionNumber, icon, title, description, kind, rows, source, allComponents, viewOnly, onAdd, onSelect, onUpdate, onRemove }) {
  return (
    <FormSection number={sectionNumber} icon={icon} title={title} description={description} action={<button type="button" className="events-inline-add next-event-inline-add" onClick={onAdd} disabled={viewOnly}><EventIcon name="plus-circle" /> Add {kind === "marketing" ? "Material" : "Requirement"}</button>}>
      <div className="events-repeat-list next-event-repeat-list">
        {!rows.length ? <EmptyRows label={kind === "marketing" ? "marketing materials" : "venue requirements"} /> : rows.map((item) => {
          const component = allComponents.find((entry) => text(entry.id) === text(item.componentId));
          const cost = componentTotal(component, item.quantity);
          const link = safeHttpUrl(component?.linkUrl);
          return (
            <article className="events-repeat-row next-event-repeat-row next-event-repeat-row--component" key={item.key}>
              <Field label="Component"><ModernSelect value={item.componentId} onChange={(value) => onSelect(item.key, value)} options={source.map((entry) => ({ value: entry.id, label: entry.name }))} placeholder="Select component" searchable disabled={viewOnly} ariaLabel="Event component" /></Field>
              <Field label="Quantity"><input type="number" min="0" step="0.01" value={item.quantity} onChange={(event) => onUpdate(item.key, { quantity: event.target.value })} disabled={viewOnly} /></Field>
              <div className="next-event-component-cost"><small>Cost</small><strong>{component ? money(cost) : "Select a component"}</strong><span>{component ? `${money(componentUnitCost(component))} / unit · ${lower(component.ownershipType) === "external_rental" ? "External Rental" : "Company Owned"}` : "Cost details appear here."}</span></div>
              <Field label="Notes" wide><textarea rows={2} value={item.notes} onChange={(event) => onUpdate(item.key, { notes: event.target.value })} maxLength={1000} disabled={viewOnly} /></Field>
              <div className="next-event-row-meta">{link ? <a href={link} target="_blank" rel="noreferrer">Open supplier link ↗</a> : <span>No external link</span>}<button type="button" onClick={() => onRemove(item.key)} disabled={viewOnly}>Remove</button></div>
            </article>
          );
        })}
      </div>
    </FormSection>
  );
}
