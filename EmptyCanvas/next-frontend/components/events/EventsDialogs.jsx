"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import EventIcon from "./EventIcon";
import ConnectedOrderStatusTabs from "../orders/ConnectedOrderStatusTabs";
import { formatEventDateTime, formatEventDateRange, formatEventSummarySchedule } from "../../lib/event-time-display.cjs";
import EventHistoryDialog from "./EventHistoryDialog";
import { HistoryIcon } from "../orders/OrderHistoryTimeline";
import { groupStationShifts } from "../../lib/event-staffing-shifts.mjs";
import { CoverageFeedback, StationShifts, useStationCoverage } from "./EventStationCoverage";
import EventStationPlanner from "./EventStationPlanner";
import EventStaffingSheet from "./EventStaffingSheet";
import EventAgenda from "./EventAgenda";
import EventBudget from "./EventBudget";
import EventStaffingPanel from "./EventStaffingPanel";
import EventStaffingPayouts from "./EventStaffingPayouts";
import { eventConfirmation, eventConfirmationLabel, eventExecutionLabel } from "../../lib/event-confirmation.mjs";

const STATUS_LABELS = {
  submitted: "Pending Confirmation",
  in_progress: "Confirmed",
  completed: "Confirmed",
  cancelled: "Cancelled",
};

const TYPE_LABELS = {
  tech_day: "Tech Day",
  seminar: "Seminar",
  steam_fair: "STEAM Fair",
  competition: "Competition",
  exhibition: "Exhibition",
  other: "Other",
};

function text(value) {
  return String(value ?? "").trim();
}

function lower(value) {
  return text(value).toLowerCase();
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeStatus(value) {
  const status = lower(value).replace(/[\s-]+/g, "_");
  if (status === "under_review" || status === "approved") return "submitted";
  return Object.prototype.hasOwnProperty.call(STATUS_LABELS, status) ? status : "submitted";
}

function formatMoney(value) {
  return new Intl.NumberFormat("en-EG", {
    style: "currency",
    currency: "EGP",
    maximumFractionDigits: 2,
  }).format(number(value));
}

const formatDateTime = formatEventDateTime;
const formatDateRange = formatEventDateRange;

function typeLabel(event) {
  const custom = text(event?.eventTypeCustom);
  if (custom) return custom;
  const type = lower(event?.eventType) || "other";
  return TYPE_LABELS[type] || type.replace(/^custom_/, "").replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function safeUrl(value) {
  const raw = text(value);
  if (!raw) return "";
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "https://operations-hub.invalid";
    const url = new URL(raw, base);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function DetailItem({ label, value, wide = false }) {
  return (
    <div className={`events-detail-item next-events-detail-item${wide ? " wide" : ""}`}>
      <small>{label}</small>
      <strong>{text(value) || "—"}</strong>
    </div>
  );
}

function ItemList({ items, component = false, empty, showCost = true }) {
  if (!Array.isArray(items) || !items.length) return <p className="next-events-empty-copy">{empty}</p>;
  return (
    <ul className="events-detail-list next-events-item-list">
      {items.map((item, index) => {
        const title = component ? item?.name : item?.title;
        const notes = component ? item?.notes : [item?.description, item?.notes].map(text).filter(Boolean).join(" · ");
        const quantity = number(item?.quantity);
        const total = number(item?.totalCost || quantity * number(item?.unitCost || item?.workingCost));
        return (
          <li key={`${text(title)}-${index}`}>
            <strong>{text(title) || "Untitled item"}</strong>
            <small>{quantity || 0} required{notes ? ` · ${notes}` : ""}{showCost ? ` · ${formatMoney(total)}` : ""}</small>
          </li>
        );
      })}
    </ul>
  );
}

function ProjectResourcePhoto({ photoUrl, title }) {
  const [failed, setFailed] = useState(false);
  const photo = safeUrl(photoUrl);
  return <span className="event-project-photo">
    {photo && !failed ? <img src={photo} alt={title} loading="lazy" decoding="async" onError={() => setFailed(true)} /> : <EventIcon name="box" />}
  </span>;
}

function ProjectResourceCards({ projects, groups, showCoverage, day, canEditTarget, onTarget, onAgenda }) {
  const [selected, setSelected] = useState(null);
  const keyOf = (project,index) => `${project.componentId || text(project.title)}-${index}`;
  const project = projects.find((row,index) => keyOf(row,index) === selected);
  if (!projects.length) return <p className="next-events-empty-copy">No stations added yet.</p>;
  const title = text(project?.title) || "Untitled project";
  const resource = project?.resource;
  const group = groups.get(title.toLowerCase());
  return <>
    <div className="event-project-grid event-project-grid--compact">
      {projects.map((row,index) => {
        const name=text(row.title) || "Untitled project";
        const count=groups.get(name.toLowerCase())?.shifts.length || 0;
        const key=keyOf(row,index);
        return <button type="button" key={key} className="event-station-list-card" aria-haspopup="dialog" onClick={() => setSelected(key)}>
          <span className="event-station-card-summary">
            <ProjectResourcePhoto key={row.resource?.photoUrl || "placeholder"} photoUrl={row.resource?.photoUrl} title="" />
            <span className="event-station-card-copy"><strong>{name}</strong>
              <span className="event-station-card-chips">
                <span><EventIcon name="box" /> Qty {number(row.quantity)}</span>
                {showCoverage && <span><EventIcon name="calendar" />{count} time {count === 1 ? "slot" : "slots"}</span>}
              </span>
            </span>
            <span className="event-station-list-chevron"><EventIcon name="chevron-right" /></span>
          </span>
        </button>;
      })}
    </div>
    {project && <EventStaffingSheet title={title} icon="box" closeLabel="Close station details" onClose={() => setSelected(null)}>
      <div className="event-station-sheet-content">
        <section className="event-station-sheet-panel">
          <div className="event-station-sheet-photo"><ProjectResourcePhoto key={resource?.photoUrl || "placeholder"} photoUrl={resource?.photoUrl} title={title} /></div>
          <div className="event-station-sheet-category"><span><EventIcon name="layers" /> Project Resource</span>{resource && <span data-active={resource.isActive}>{resource.isActive ? "Active" : "Inactive"}</span>}</div>
          <dl className="event-station-sheet-facts">
            <div><dt>Source type</dt><dd>{resource ? resource.ownershipType === "external_rental" ? "External Rental" : "Company Owned" : "—"}</dd></div>
            <div><dt>Required qty.</dt><dd>{number(project.quantity)}</dd></div>
          </dl>
        </section>
        {showCoverage && <section className="event-station-sheet-panel"><h4><EventIcon name="calendar" /> Time slots</h4>
          <StationShifts group={group} day={day} canEdit={canEditTarget} onEdit={slot => {setSelected(null);onTarget(slot);}} />
        </section>}
        {onAgenda && <button type="button" className="event-station-sheet-agenda" onClick={() => {setSelected(null);onAgenda(day);}}><EventIcon name="clock" /> Open Agenda <EventIcon name="chevron-right"/></button>}
      </div>
    </EventStaffingSheet>}
  </>;
}

const DETAIL_TABS = [
  { id: "overview", label: "Overview", icon: "clipboard" },
  { id: "projects", label: "Projects", icon: "box" },
  { id: "logistics", label: "Logistics & Venue", icon: "tool" },
  { id: "marketing", label: "Marketing", icon: "image" },
];

function DetailPanel({ title, icon, children, wide = false, action, className = "" }) {
  return <section className={`event-detail-panel${wide ? " event-detail-panel--wide" : ""}${className ? ` ${className}` : ""}`}>
    <h3><span className="event-detail-panel-icon"><EventIcon name={icon} /></span>{title}{action}</h3>
    <div className="event-detail-panel-body">{children}</div>
  </section>;
}

function SummaryItem({ icon, label, value }) {
  return <div className="event-detail-summary-item"><span className="event-detail-summary-icon"><EventIcon name={icon} /></span><div><strong>{text(value) || "—"}</strong><small>{label}</small></div></div>;
}

function CalendarEventSummary({ event, statusLabel, statusTone, full, projectCount }) {
  const schedule = formatEventSummarySchedule(event);
  return <header className="event-overview-summary" aria-label="Event summary">
    <div className="event-overview-summary-top">
      <div className="event-overview-name">
        <h2>{event.eventName || "Untitled Event"}</h2>
        <p className="event-overview-type">{typeLabel(event)}</p>
      </div>
      <span className={`event-overview-status event-overview-status--${statusTone}`}><span aria-hidden="true" />{statusLabel}</span>
    </div>
    <div className="event-overview-schedule">
      <div className="event-overview-date-tile" aria-hidden="true"><strong>{schedule.day}</strong><small>{schedule.month}</small></div>
      <div className="event-overview-date-copy"><strong>{schedule.date}</strong>{schedule.time && <small>{schedule.time}</small>}</div>
    </div>
    {full && <div className="event-overview-metrics">
      <SummaryItem icon="user" label="Expected attendees" value={event.expectedAttendees ?? "—"} />
      <SummaryItem icon="box" label="Stations" value={event.summaryFormat ? "—" : projectCount} />
    </div>}
  </header>;
}

function DetailField({ label, value, icon, wide = false, highlight = false }) {
  if (!icon) return <div className="event-detail-field"><small>{label}</small><strong>{text(value) || "—"}</strong></div>;
  return <div className={`event-detail-field event-detail-field--icon${wide ? " event-detail-field--wide" : ""}${highlight ? " event-detail-field--highlight" : ""}`}>
    <span className="event-detail-field-icon"><EventIcon name={icon} /></span>
    <div className="event-detail-field-text"><small>{label}</small><strong>{text(value) || "—"}</strong></div>
  </div>;
}

// Calendar and request pages share the presentation, but keep their own authorization flows.
export function EventsDetailsModal(props) {
  if (!props.event) return null;
  return <EventDetailsContent key={props.event.id} {...props} />;
}

function EventDetailsContent({ event, busy, onClose, onDownload, onWorkflow, onRequestAction,
  canRequestActions, canEdit = canRequestActions, canCancel = canRequestActions,
  canWorkflow = canRequestActions, canExport = true, canArchive = false, canDelete = false, calendarMode = false,
  canOpenRequests = true, canViewStaffing = false, canViewPayouts = false, onUpdateStatus, statusError, onDismissStatusError,
  initialTab = "overview", canPlanStaffing = false, canAddStation = false, stationNeedsPassword = false, canEditLogistics = false, refreshDetails }) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [staffingDay, setStaffingDay] = useState("");
  const [agendaSlot, setAgendaSlot] = useState(null);
  const [budgetVisited, setBudgetVisited] = useState(initialTab === "budget");
  const detailScroll = useRef(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const actionsRef = useRef(null);
  const actionsButton = useRef(null);
  const statusButton = useRef(null);
  const statusAnchor = useRef(null);
  function closeStatusMenu() {
    setStatusOpen(false);
    statusButton.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!calendarMode) return;
    const dismiss = e => {
      if (historyOpen || busy || document.querySelector("dialog[data-event-staffing-sheet][open]")) return;
      if (e.key === "Tab" && statusOpen && statusAnchor.current) {
        const controls = [...statusAnchor.current.querySelectorAll("button:not(:disabled)")];
        if (!controls.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        if (!statusAnchor.current.contains(document.activeElement) ||
            (e.shiftKey && document.activeElement === first) ||
            (!e.shiftKey && document.activeElement === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
        return;
      }
      if (e.key !== "Escape") return;
      if (actionsOpen) {
        setActionsOpen(false);
        actionsButton.current?.focus();
      } else if (statusOpen) {
        e.preventDefault();
        closeStatusMenu();
      } else onClose();
    };
    const outside = e => { if (actionsOpen && !actionsRef.current?.contains(e.target)) setActionsOpen(false); };
    document.addEventListener("keydown", dismiss);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("pointerdown", outside);
    };
  }, [calendarMode, historyOpen, actionsOpen, statusOpen, busy, onClose]);
  const [viewportStyle, setViewportStyle] = useState(null);
  useEffect(() => {
    if (!calendarMode) return;
    const viewport = window.visualViewport;
    function resize() {
      const top = Math.max(0, viewport?.offsetTop || 0);
      const available = Math.min(viewport?.height || window.innerHeight, Math.max(1, window.innerHeight - top));
      setViewportStyle({ "--event-sheet-top": `${top}px`, "--event-sheet-height": `${Math.floor(available)}px`,
        "--event-sheet-gesture-extension": top + available >= window.innerHeight - 1 ? "var(--event-sheet-extra-inset)" : "0px" });
    }
    resize();
    window.addEventListener("resize", resize);
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    return () => { window.removeEventListener("resize", resize); viewport?.removeEventListener("resize", resize); viewport?.removeEventListener("scroll", resize); };
  }, [calendarMode]);
  const full = !calendarMode || canOpenRequests;
  const showStaffing = calendarMode && canViewStaffing;
  const showPayouts = calendarMode && canViewPayouts;
  const defaultTabs = full ? DETAIL_TABS : DETAIL_TABS.filter(item => item.id === "overview");
  const hasBudget = calendarMode && full && !event.summaryFormat;
  const tabs = [defaultTabs[0],
    ...(showStaffing ? [{ id: "staffing", label: "Staffing", icon: "user" }] : []),
    ...(showPayouts ? [{ id: "payouts", label: "Payouts", icon: "file-text" }] : []),
    ...defaultTabs.slice(1).flatMap(item => item.id === "projects" && hasBudget
      ? [item, ...(showStaffing ? [{ id:"agenda",label:"Agenda",icon:"clock" }] : []),
        {id:"budget",label:"Budget",icon:"credit-card"}] : [item])];
  const tab = tabs.some(item => item.id === activeTab) ? activeTab : "overview";
  const mapUrl = full ? safeUrl(event.locationUrl) : "";
  const utilities = [event.requiresPower && "Power points", event.requiresInternet && "Internet", event.requiresSoundSystem && "Sound system"].filter(Boolean).join(" · ") || "No special utilities selected";
  const status = normalizeStatus(event.status);
  const confirmation = eventConfirmation(event.status);
  const workflow = confirmation === "pending"
    ? { targetStatus: "in_progress", label: "Confirm Event" }
    : !calendarMode && status === "in_progress"
      ? { targetStatus: "completed", label: "Mark as completed" }
      : null;
  const showWorkflow = full && canWorkflow && workflow && (!calendarMode || !event.isArchived);
  const canWorkflowStatus = calendarMode && full && canWorkflow && !event.isArchived;
  const canConfirmStatus = canWorkflowStatus && ["submitted", "cancelled"].includes(status);
  const canDoneStatus = canWorkflowStatus && ["submitted", "in_progress", "cancelled"].includes(status);
  const canCancelStatus = calendarMode && full && canCancel && !event.isArchived && confirmation !== "cancelled";
  const projects = Array.isArray(event.projects) ? event.projects : [];
  const from = String(event.eventStartDate || "").slice(0, 10);
  const to = String(event.eventEndDate || event.eventStartDate || "").slice(0, 10);
  const [selectedDay, setSelectedDay] = useState(from);
  const day = selectedDay >= from && selectedDay <= to ? selectedDay : from;
  const showCoverage = full && showStaffing && !event.summaryFormat && Boolean(from);
  const coverage = useStationCoverage({ enabled: showCoverage && tab === "projects", eventId: event.id, day });
  function refreshCoverage() {
    coverage.refresh();
  }
  const groups = groupStationShifts(coverage.data?.slots || []);
  const stationKeys = new Set(projects.map(project => text(project.title).toLowerCase()));
  const otherGroups = [...groups].filter(([key]) => key && !stationKeys.has(key)).map(([, group]) => group);
  const canPlan = calendarMode && !event.summaryFormat && canPlanStaffing && !event.isArchived && ["submitted", "in_progress"].includes(status);
  const canEditTarget = false;

  function openAgenda(nextDay, slotId = null) {
    setSelectedDay(nextDay);
    changeTab("agenda");
    setAgendaSlot(slotId);
  }

  function openStaffing(nextDay, target = null) {
    if (target?.agendaSlotId) return openAgenda(nextDay,target.agendaSlotId);
    setStaffingDay(nextDay);

    setActiveTab("staffing");
  }

  function changeTab(next) {
    if (next !== "staffing") {

      setStaffingDay("");
    }
    if (next !== "agenda") setAgendaSlot(null);
    if (next === "budget") setBudgetVisited(true);
    if (next !== tab && detailScroll.current) detailScroll.current.scrollTop = 0;
    setActiveTab(next);
  }

  const marketing = Array.isArray(event.marketingMaterials) ? event.marketingMaterials : [];
  const requirements = Array.isArray(event.venueRequirements) ? event.venueRequirements : [];

  function venuePanel() {
    return <DetailPanel title="Venue & Setup" icon="map-pin">
      <div className="event-detail-fields">
        {full && <DetailField label="Venue" icon={calendarMode ? "building" : undefined} value={event.venueName} />}
        <DetailField label="Governorate" icon={calendarMode ? "map-pin" : undefined} value={event.governorate} />
        {full && <><DetailField label="Venue type" icon={calendarMode ? "layers" : undefined} value={event.venueType} /><DetailField label="Setup time" icon={calendarMode ? "calendar" : undefined} value={formatDateTime(event.venueSetupTime)} /><DetailField label="Utilities" icon={calendarMode ? "zap" : undefined} wide={calendarMode} highlight={calendarMode} value={utilities} /></>}
      </div>
      {mapUrl && <a className="event-detail-map" href={mapUrl} target="_blank" rel="noreferrer">Open map location <EventIcon name="external-link" /></a>}
    </DetailPanel>;
  }

  const canShowEventActions = full && (canDelete || (!event.isArchived && (canEdit || canArchive)));
  const canShowHistory = full && !event.summaryFormat;
  const canUpdateStatus = canConfirmStatus || canDoneStatus || canCancelStatus;
  const statusPickerOpen = canUpdateStatus && statusOpen;
  useEffect(() => {
    if (statusOpen && !canUpdateStatus) setStatusOpen(false);
  }, [statusOpen, canUpdateStatus]);
  const statusChoices = [
    { value: "in_progress", label: "In Progress", icon: "activity", tone: "progress", visible: canWorkflowStatus, enabled: canConfirmStatus },
    { value: "completed", label: "Done", icon: "check-circle", tone: "done", visible: canWorkflowStatus, enabled: canDoneStatus },
    { value: "cancelled", label: "Cancelled", icon: "x-circle", tone: "cancel", visible: calendarMode && full && canCancel, enabled: canCancelStatus },
  ].filter(choice => choice.visible);
  const selectStatus = choice => {
    if (busy || !choice.enabled) return;
    closeStatusMenu();
    if (choice.value === "cancelled") onRequestAction("cancel");
    else onUpdateStatus?.(choice.value);
  };
  const hasFooterButtons = canExport || canShowHistory || canUpdateStatus;
  const statusLabel = calendarMode ? eventExecutionLabel(event.status) : eventConfirmationLabel(event.status);
  const statusTone = status === "submitted" ? "pending" : status;
  const content = (
    <div style={calendarMode ? viewportStyle : undefined} className={`events-modal-overlay next-modal-layer event-detail-overlay${calendarMode ? " event-detail-overlay--sheet" : ""}`}  role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) { if (statusPickerOpen) closeStatusMenu(); else onClose(); } }}>
      <section className={`events-modal next-modal event-detail-v2${calendarMode ? " event-detail-v2--sheet" : ""}${statusPickerOpen ? " is-status-picker-open" : ""}`} role="dialog" aria-modal="true" aria-label="Event details">
        {calendarMode && <span className="event-detail-floating-icon" aria-hidden="true"><EventIcon name="calendar" /></span>}
        <div className="event-detail-body" inert={statusPickerOpen || undefined}>
        {calendarMode && <>
          <div className="event-details-chrome">
            <div className="event-details-action-menu" ref={actionsRef}>
              {canShowEventActions && <button ref={actionsButton} type="button" className="event-details-chrome-icon"
                aria-label="Event actions" aria-expanded={actionsOpen} disabled={busy} onClick={() => setActionsOpen(value => !value)}>
                <EventIcon name="more-horizontal" />
              </button>}
              {canShowEventActions && actionsOpen && <div className="event-details-menu-items" role="group" aria-label="Event actions">
                {!event.isArchived && canEdit && <button type="button" disabled={busy} onClick={() => {setActionsOpen(false);onRequestAction("edit");}}><EventIcon name="edit-3"/>Edit</button>}
                {!event.isArchived && canArchive && <button type="button" disabled={busy} onClick={() => {setActionsOpen(false);onRequestAction("archive");}}><EventIcon name="archive"/>Archive</button>}
                {canDelete && <button type="button" className="event-detail-danger" disabled={busy} onClick={() => {setActionsOpen(false);onRequestAction("delete");}}><EventIcon name="trash-2"/>Delete</button>}
              </div>}
            </div>
            <h2 className="event-detail-sheet-title">{event.eventCode || "Event request"}</h2>
            <button type="button" className="event-details-chrome-icon event-details-close-x" disabled={busy} aria-label="Close" onClick={onClose}><EventIcon name="x"/></button>
          </div>
        </>}
        {calendarMode ? <CalendarEventSummary event={event} statusLabel={statusLabel} statusTone={statusTone} full={full} projectCount={projects.length} /> : <>
        <header className="event-detail-header">
          <div className="event-detail-hero">
            {!calendarMode && <span className="event-detail-hero-icon"><EventIcon name="calendar" /></span>}
            <div className="event-detail-hero-text"><small>{event.eventCode || "Event request"}</small><h2>{event.eventName || "Untitled Event"}</h2><p><EventIcon name="calendar" />{formatDateRange(event)}</p></div>
          </div>
          {!calendarMode && <div className="event-detail-header-side">
            <div className="event-detail-status-row"><span className={`event-detail-status event-detail-status--${confirmation}`}><EventIcon name={confirmation === "confirmed" ? "check-circle" : confirmation === "cancelled" ? "x-circle" : "clock"} />{eventConfirmationLabel(event.status)}</span>{!calendarMode && <button type="button" className="event-detail-close" aria-label="Close" onClick={onClose}>×</button>}</div>
            {!calendarMode && <div className="event-detail-actions">
              {canEdit && <button type="button" disabled={busy} onClick={() => onRequestAction("edit")}><EventIcon name="edit-3" />Edit</button>}
              {showWorkflow && <button type="button" className="event-detail-primary" disabled={busy} onClick={() => onWorkflow(workflow.targetStatus)}><EventIcon name="check" />{workflow.label}</button>}
              {full && canExport && <button type="button" onClick={onDownload}><EventIcon name="download" />PDF</button>}
              {canCancel && status !== "cancelled" && <button type="button" className="event-detail-danger" disabled={busy} onClick={() => onRequestAction("cancel")}>Cancel request</button>}
            </div>}
          </div>}
        </header>

        <div className="event-detail-summary">
          <SummaryItem icon="layers" label="Event Type" value={typeLabel(event)} />
          <SummaryItem icon={calendarMode ? "calendar" : "clipboard"} label="Organization" value={event.organizationName} />
          {full && <><SummaryItem icon="user" label="Expected Attendees" value={event.expectedAttendees ?? "—"} /><SummaryItem icon="box" label={calendarMode ? "Stations" : "Projects"} value={event.summaryFormat ? "—" : projects.length} /></>}
        </div>
        </>}

        {(full || showStaffing || showPayouts) && (calendarMode ?
          <ConnectedOrderStatusTabs tabs={tabs.map(item => ({
            key: item.id,
            icon: item.id === "overview" ? "calendar" : item.icon,
            label: (item.id === "marketing" ? "Media" : item.id === "projects" ? "Stations" : item.id === "logistics" ? "Logistics" : item.label) + (item.id === "projects" && !event.summaryFormat ? ` (${projects.length})` : ""),
          }))} active={tab} onChange={changeTab} label="Event detail sections" panelId="eventDetailsSections" fill eventDetail Icon={EventIcon} />
          : <nav className="event-detail-tabs" aria-label="Event detail sections">
          {tabs.map(item => <button key={item.id} type="button" className={tab === item.id ? "is-active" : ""} aria-pressed={tab === item.id} onClick={() => changeTab(item.id)}><EventIcon name={calendarMode && item.id === "overview" ? "calendar" : item.icon} /><span>{calendarMode && item.id === "marketing" ? "Media" : calendarMode && item.id === "projects" ? "Stations" : calendarMode && item.id === "logistics" ? "Logistics" : item.label}{item.id === "projects" && !event.summaryFormat ? ` (${projects.length})` : ""}</span></button>)}
        </nav>)}

        <div className="event-detail-scroll" ref={detailScroll}
          id={calendarMode && (full || showStaffing || showPayouts) ? "eventDetailsSections" : undefined}
          role={calendarMode && (full || showStaffing || showPayouts) ? "tabpanel" : undefined}
          aria-labelledby={calendarMode && (full || showStaffing || showPayouts) ? `eventDetailsSections-tab-${tab}` : undefined}>
          {showStaffing && tab === "staffing" ? <EventStaffingPanel event={event} initialDay={staffingDay} showGeneralTeam={showCoverage} onSaved={refreshCoverage} /> : null}
          {showPayouts && tab === "payouts" ? <EventStaffingPayouts event={event} /> : null}
          {tab === "overview" && <div className="event-detail-layout">
            {calendarMode ? <>
              <DetailPanel title="Organization" icon="building" className="event-overview-organization-panel event-overview-info-panel">
                <div className="event-detail-fields">
                  <DetailField label="School / Organization" icon="building" wide value={event.organizationName} />
                  <DetailField label="Governorate" icon="map-pin" wide={!mapUrl} value={event.governorate} />
                  {mapUrl && <div className="event-overview-location-cell">
                    <a className="event-overview-location-button" href={mapUrl} target="_blank" rel="noopener noreferrer"><EventIcon name="map-pin" /><span>Location</span><EventIcon name="external-link" /></a>
                  </div>}
                </div>
              </DetailPanel>
              {full && <DetailPanel title="Contact Information" icon="user" className="event-overview-contact-panel event-overview-info-panel">
                <div className="event-detail-fields">
                  <DetailField label="Contact person" icon="user" wide value={event.contactPerson} />
                  <DetailField label="Phone" icon="phone" value={event.contactPhone} />
                  <DetailField label="Email" icon="mail" value={event.contactEmail} />
                </div>
              </DetailPanel>}
            </> : full && <DetailPanel title="Contact Information" icon="user"><div className="event-detail-fields">
              <DetailField label="Contact person" value={event.contactPerson} /><DetailField label="Phone" value={event.contactPhone} /><DetailField label="Email" value={event.contactEmail} /><DetailField label="Requested by" value={event.requesterName} /><DetailField label="Created" value={formatDateTime(event.createdAt)} />
            </div></DetailPanel>}
            {!calendarMode && venuePanel()}
            {full && <><DetailPanel title="Target Audience" icon="user"><p className="event-detail-note">{text(event.audience) || "—"}</p></DetailPanel><DetailPanel title="Operations Notes" icon="file-text"><p className="event-detail-note">{text(event.operationsNotes) || "—"}</p></DetailPanel></>}
          </div>}
          {full && tab === "projects" && <div className="event-detail-layout" aria-label={calendarMode ? "Stations for selected day" : undefined}>
            {calendarMode ? <section className="event-stations-compact" aria-label="Stations">
              <div className="event-stations-compact__top event-stations-compact__toolbar">
                {showCoverage && from !== to && <div className="event-stations-compact__day">
                  <input type="date" aria-label="Event day" value={day} min={from} max={to} onChange={e => {
                    const value = e.target.value;
                    if (value && value >= from && value <= to) setSelectedDay(value);
                  }} />
                </div>}
                {canPlan && canAddStation && <EventStationPlanner event={event} needsPassword={stationNeedsPassword}
                  selectedDay={day} onAgenda={openAgenda}
                  refreshDetails={savedDay => { setSelectedDay(savedDay); refreshCoverage(); void refreshDetails?.(); }} />}
              </div>
              {showCoverage && (coverage.error || !coverage.data?.ready) && <CoverageFeedback coverage={coverage} />}
              <ProjectResourceCards projects={projects} groups={groups} showCoverage={coverage.data?.ready === true}
                day={day} canEditTarget={canEditTarget} onTarget={slot => openStaffing(day, slot)}
                onAgenda={showCoverage ? openAgenda : null} />
            </section> : <DetailPanel title={`Projects (${projects.length})`} icon="box" wide>
              <ItemList items={projects} empty="No projects were added." />
            </DetailPanel>}
            {otherGroups.length > 0 && <DetailPanel title="Other duties" icon="clipboard" wide>
              {otherGroups.map(group => <section className="event-station-extra-duty" key={group.station}>
                <h4>{group.station}</h4>
                <StationShifts {...{ group, day }} canEdit={canEditTarget} onEdit={slot => openStaffing(day, slot)} />
              </section>)}
            </DetailPanel>}
          </div>}
          {hasBudget && budgetVisited && <div className="event-detail-layout" style={tab === "budget" ? undefined : {display:"none"}}><DetailPanel title="Event Budget" icon="credit-card" wide>
            <EventBudget event={event} />
          </DetailPanel></div>}
          {tab === "agenda" && <div className="event-detail-layout"><DetailPanel title="Agenda" icon="clock" wide>
            <EventAgenda event={event} {...{from,to,day}} onDay={setSelectedDay} canEdit={canPlan && canAddStation}
              initialSlot={agendaSlot} onStaffing={openStaffing} onSaved={refreshCoverage} />
          </DetailPanel></div>}
          {full && tab === "logistics" && <div className="event-detail-layout">
            {calendarMode && canEditLogistics && !event.isArchived && confirmation !== "cancelled" ? <button type="button" className="event-logistics-edit" onClick={() => onRequestAction("edit-logistics")}>Edit Logistics</button> : null}
            {calendarMode ? (event.venueSetupTime || event.requiresPower || event.requiresInternet || event.requiresSoundSystem) && <DetailPanel title="Setup" icon="tool"><div className="event-detail-fields">
              {event.venueSetupTime && <DetailField label="Setup time" icon="calendar" value={formatDateTime(event.venueSetupTime)} />}
              {(event.requiresPower || event.requiresInternet || event.requiresSoundSystem) && <DetailField label="Utilities" icon="zap" value={utilities} />}
            </div></DetailPanel> : venuePanel()}
            <DetailPanel title={calendarMode ? "Equipment Requirements" : "Venue Requirements"} icon="tool"><ItemList items={requirements} component showCost={!calendarMode} empty="No venue requirements were added." /></DetailPanel>
            {(!calendarMode || text(event.venueNotes)) && <DetailPanel title={calendarMode ? "Logistics Notes" : "Venue Notes"} icon="file-text" wide><p className="event-detail-note">{text(event.venueNotes) || "—"}</p></DetailPanel>}
            {!calendarMode && <DetailPanel title="Cost Summary" icon="clipboard" wide><div className="event-detail-costs"><DetailField label="Working cost" value={formatMoney(event.workingCost)} /><DetailField label="Transport cost" value={formatMoney(event.transportCost)} /><DetailField label="Total cost" value={formatMoney(event.totalCost)} /></div></DetailPanel>}
          </div>}
          {full && tab === "marketing" && <div className="event-detail-layout"><DetailPanel title={`Marketing Materials (${marketing.length})`} icon="image" wide><ItemList items={marketing} component showCost={!calendarMode} empty="No marketing materials were added." /></DetailPanel></div>}
        </div>
        </div>
        {calendarMode && (hasFooterButtons || statusError) && <footer className="event-detail-sheet-footer">
          {statusError && <div className="event-detail-update-error" role="alert" inert={statusPickerOpen || undefined}><span>{statusError}</span>
            <button type="button" aria-label="Dismiss error" onClick={onDismissStatusError}><EventIcon name="x" /></button>
          </div>}
          {hasFooterButtons && <div className="event-detail-sheet-buttons" role="group" aria-label="Event tools">
            {(canExport || canShowHistory) && <div className="event-details-tools" inert={statusPickerOpen || undefined}>
              {canExport && <a aria-label="Download PDF" title="Download PDF" href={`/next/api/events/pdf-direct?id=${encodeURIComponent(event.id)}`} target="_blank" rel="noreferrer"><EventIcon name="download"/><span>PDF</span></a>}
              {canShowHistory && <button type="button" aria-label="Event history" title="History" aria-haspopup="dialog" disabled={busy} onClick={() => {setActionsOpen(false);setStatusOpen(false);setHistoryOpen(true);}}><HistoryIcon/><span>History</span></button>}
            </div>}
            {canUpdateStatus && <div className="event-status-picker-anchor" ref={statusAnchor}>
              {statusPickerOpen && <div className="event-detail-status-picker" id="event-execution-status-options" role="group" aria-label="Update event status">
                {statusChoices.map(choice => <button key={choice.value} type="button"
                  className={`event-detail-status-choice event-status-picker-tile is-${choice.tone}${status === choice.value ? " is-current" : ""}`}
                  aria-pressed={status === choice.value} disabled={busy || !choice.enabled} onClick={() => selectStatus(choice)}>
                  <span className="event-status-picker-icon"><EventIcon name={choice.icon}/></span>
                  <span className="event-status-picker-label">{choice.label}</span>
                  {status === choice.value
                    ? <span className="event-status-picker-current" aria-hidden="true"><EventIcon name="check"/></span>
                    : <span className="event-status-picker-chevron" aria-hidden="true"><EventIcon name="chevron-right"/></span>}
                </button>)}
              </div>}
              <button ref={statusButton} type="button" className="event-detail-sheet-update" disabled={busy} aria-expanded={statusPickerOpen}
                aria-controls={statusPickerOpen ? "event-execution-status-options" : undefined}
                onClick={() => {setActionsOpen(false); if (statusPickerOpen) closeStatusMenu(); else setStatusOpen(true);}}>
                <EventIcon name="refresh-cw"/><span>Update Status</span>{statusPickerOpen && <span className="event-status-picker-trigger-close" aria-hidden="true"><EventIcon name="x"/></span>}
              </button>
            </div>}
          </div>}
        </footer>}
        {statusPickerOpen && <div className="event-status-picker-backdrop" aria-hidden="true" onClick={closeStatusMenu}/>}
        {calendarMode && canShowHistory && historyOpen && <EventHistoryDialog event={event} sheetViewport={viewportStyle} onClose={() => setHistoryOpen(false)} />}
      </section>
    </div>
  );
  return calendarMode && typeof document !== "undefined" ? createPortal(content, document.body) : content;
}

export function AuthorizationModal({ authorization, busy, error, onClose, onPassword, onSubmit }) {
  if (!authorization) return null;
  return (
    <div className="events-modal-overlay next-modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="events-modal events-modal--authorization next-modal next-events-auth-modal" onSubmit={onSubmit}>
        <header className="events-modal__header next-events-modal-head"><div><span className="next-events-kicker">Admin verification</span><h2>{authorization.title}</h2><p>Enter the shared Events Admin password to continue.</p></div><button type="button" className="events-modal__close next-modal-close" onClick={onClose}>×</button></header>
        <label className="events-field next-field"><span>Admin password</span><input autoFocus type="password" value={authorization.password} onChange={(event) => onPassword(event.target.value)} placeholder="Enter Admin password" /></label>
        {error ? <div className="events-form-error next-events-form-error">{error}</div> : null}
        <footer className="events-modal__actions next-events-modal-actions"><span /><div><button type="button" className="events-secondary-btn secondary" onClick={onClose}>Cancel</button><button type="submit" className="events-primary-btn primary" disabled={busy}>{busy ? "Verifying..." : "Verify & continue"}</button></div></footer>
      </form>
    </div>
  );
}

export function ConfirmationModal({ confirmation, busy, onClose, onConfirm }) {
  if (!confirmation) return null;
  return (
    <div className="events-modal-overlay next-modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="events-modal events-modal--workflow-confirm next-modal next-events-confirm-modal" role="dialog" aria-modal="true">
        <header className="events-modal__header next-events-modal-head"><div><span className="next-events-kicker">Confirm action</span><h2>{confirmation.title}</h2><p>{confirmation.message}</p></div><button type="button" className="events-modal__close next-modal-close" onClick={onClose}>×</button></header>
        <footer className="events-modal__actions next-events-modal-actions"><span /><div><button type="button" className="events-secondary-btn secondary" onClick={onClose}>Back</button><button type="button" className={confirmation.danger ? "danger" : "primary"} disabled={busy} onClick={onConfirm}>{busy ? "Updating..." : confirmation.label}</button></div></footer>
      </section>
    </div>
  );
}

export function ProfileModal({ profileState, onClose }) {
  if (!profileState) return null;
  const profile = profileState.profile || {};
  const initials = (text(profile.name || profileState.name) || "U").split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("");
  return (
    <div className="events-modal-overlay next-modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="events-modal next-modal next-events-profile-modal" role="dialog" aria-modal="true">
        <header className="events-modal__header next-events-modal-head"><div><span className="next-events-kicker">Created by</span><h2>{profile.name || profileState.name || "Team member"}</h2><p>{[profile.position, profile.department].map(text).filter(Boolean).join(" · ") || "Team member"}</p></div><button type="button" className="events-modal__close next-modal-close" onClick={onClose}>×</button></header>
        {profileState.loading ? <div className="next-events-profile-state">Loading profile details...</div> : profileState.error ? <div className="events-form-error next-events-form-error">{profileState.error}</div> : (
          <div className="next-events-profile-body">
            <div className="next-events-avatar">{profile.photoUrl ? <img src={profile.photoUrl} alt="" /> : <span>{initials}</span>}</div>
            <div className="events-detail-grid next-events-detail-grid">
              <DetailItem label="Name" value={profile.name || profile.username} />
              <DetailItem label="Department" value={profile.department} />
              <DetailItem label="Position" value={profile.position} />
              <DetailItem label="Employee code" value={profile.employeeCode} />
              <DetailItem label="Phone" value={profile.phone} />
              <DetailItem label="Email" value={profile.email} />
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
