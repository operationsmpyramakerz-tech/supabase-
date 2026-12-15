"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { navigateWithinApp } from "../../lib/client-navigation";
import EventIcon from "./EventIcon";
import EventsAddDock from "./EventsAddDock";
import EventRequestFormClient from "./EventRequestFormClient";
import EventDateJump from "./EventDateJump";
import ConnectedOrderStatusTabs from "../orders/ConnectedOrderStatusTabs";
import { AuthorizationModal, ConfirmationModal, EventsDetailsModal } from "./EventsDialogs";
import { featureAllowed } from "../../lib/feature-permissions-registry";
import { eventRequestScopeFor } from "../../lib/event-request-scope.mjs";
import { eventCalendarSummary } from "../../lib/events-read-policy";
import { eventConfirmation, eventConfirmationLabel } from "../../lib/event-confirmation.mjs";
import { localDay, startOfDay, dateKey, sameDay, startDate, endDate, calendarFrameForDay, isScheduledEvent, calendarMonthDays, shiftCalendarMonth, hasEventsNextMonth, CALENDAR_FIRST_YEAR, CALENDAR_LAST_YEAR } from "../../lib/event-calendar-dates.mjs";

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

function formatDate(value, options = { day: "2-digit", month: "short", year: "numeric" }) {
  const date = value instanceof Date ? value : localDay(value);
  return date ? date.toLocaleDateString("en-GB", options) : "—";
}

function typeLabel(event) {
  const custom = text(event?.eventTypeCustom);
  if (custom) return custom;
  const key = lower(event?.eventType) || "other";
  return TYPE_LABELS[key] || key.replace(/^custom_/, "").replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function allowedSet(account) {
  return new Set((Array.isArray(account?.allowedPages) ? account.allowedPages : []).map(lower));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, { credentials: "include", cache: "no-store", ...options, headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers } });
  if (response.status === 401 && !options.body) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    throw new Error("Your session has expired.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.ok === false) throw new Error(text(body?.error) || "Unable to load the event schedule.");
  return body;
}

function StatusPill({ status }) {
  const key = eventConfirmation(status);
  return <span className={`agenda-status agenda-status--${key}`}><EventIcon name={key === "confirmed" ? "check-circle" : key === "cancelled" ? "x-circle" : "clock"} />{eventConfirmationLabel(status)}</span>;
}

// Independent action trigger: never nest buttons inside the card button.
function EventCardActions({ event, canEdit, canArchive, canExport, busy, onAction, open, onToggle, onClose }) {
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const [position, setPosition] = useState(null);
  const options = [
    ...(canEdit && !event.isArchived ? [{ key: "edit", label: "Edit Event", icon: "edit-3" }] : []),
    ...(canExport ? [{ key: "pdf", label: "Download PDF", icon: "download" }] : []),
    ...(canArchive && !event.isArchived ? [{ key: "archive", label: "Delete / Archive", icon: "trash-2" }] : []),
  ];
  useEffect(() => {
    if (!open) { setPosition(null); return; }
    function place() {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const vv = window.visualViewport;
      const left = vv?.offsetLeft || 0, top = vv?.offsetTop || 0;
      const width = vv?.width || window.innerWidth, height = vv?.height || window.innerHeight;
      const menuWidth = Math.min(224, width - 16);
      const below = top + height - rect.bottom - 12;
      const above = rect.top - top - 12;
      const showAbove = below < options.length * 48 + 16 && above > below;
      setPosition({ left: Math.max(left + 8, Math.min(rect.right - menuWidth, left + width - menuWidth - 8)), width: menuWidth,
        top: showAbove ? undefined : rect.bottom + 6, bottom: showAbove ? window.innerHeight - rect.top + 6 : undefined,
        maxHeight: Math.max(48, showAbove ? above : below) });
    }
    function outside(e) { if (!triggerRef.current?.contains(e.target) && !menuRef.current?.contains(e.target)) onClose(); }
    function key(e) { if (e.key === "Escape") { e.preventDefault(); onClose(); triggerRef.current?.focus(); } }
    place();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", key);
      window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place); window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open, options.length, onClose]);
  useEffect(() => { if (open && position) menuRef.current?.querySelector("button, a")?.focus({ preventScroll: true }); }, [open, Boolean(position)]);
  if (!options.length) return null;
  return <>
    <button ref={triggerRef} type="button" className="agenda-row-more" aria-label={`Actions for ${event.eventName || event.eventCode || "event"}`} aria-expanded={open} disabled={busy} onClick={onToggle}><EventIcon name="more-horizontal"/></button>
    {open && position && createPortal(<div ref={menuRef} className="agenda-event-actions-menu" style={position} role="group" aria-label="Event actions" onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && !triggerRef.current?.contains(e.relatedTarget)) onClose(); }}>
      {options.map(option => option.key === "pdf"
        ? <a key={option.key} href={`/next/api/events/pdf-direct?id=${encodeURIComponent(event.id)}`} target="_blank" rel="noreferrer" onClick={onClose}><span><EventIcon name={option.icon}/></span>{option.label}</a>
        : <button key={option.key} type="button" className={option.key === "archive" ? "is-danger" : ""} onClick={() => { onClose(); onAction(option.key, event); }}><span><EventIcon name={option.icon}/></span>{option.label}</button>)}
    </div>, document.body)}
  </>;
}

function DetailsModal({ event, canOpenRequests, canViewStaffing, canViewPayouts, canCancel, canConfirm, onConfirmEvent, onRequestAction, onClose, busy, ...planning }) {
  useEffect(() => {
    if (!event) return undefined;
    const onKey = (keyEvent) => { if (keyEvent.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [event, onClose]);
  return <EventsDetailsModal {...planning} event={event} calendarMode canOpenRequests={canOpenRequests} canViewStaffing={canViewStaffing} canViewPayouts={canViewPayouts} canCancel={canCancel} canWorkflow={canConfirm} onConfirmEvent={onConfirmEvent} onRequestAction={onRequestAction} onClose={onClose} busy={busy} />;
}

export default function EventsCalendarClient({ account, initialEvents = [], canMutateRequests = false, canArchiveRequests = false, canPlanStaffing = false, eventApprovalEnabled = false, initialTodayKey }) {
  const access = useMemo(() => allowedSet(account), [account]);
  const hasRequestPage = access.has("event requests") && featureAllowed(account, "events.requests.view");
  const canCreatePending = hasRequestPage && canMutateRequests && featureAllowed(account, "events.requests.create");
  const canCreateConfirmed = hasRequestPage && featureAllowed(account, "events.requests.create_confirmed");
  const canOpenRequests = access.has("event requests") && featureAllowed(account, "events.requests.view")
    && !["own", "team", "none"].includes(eventRequestScopeFor(account, "events.requests.view"));
  const canEdit = canMutateRequests && canOpenRequests && featureAllowed(account, "events.requests.edit");
  const canCancel = canMutateRequests && canOpenRequests && featureAllowed(account, "events.requests.cancel");
  const canExport = canOpenRequests && featureAllowed(account, "events.requests.pdf")
    && !["own", "team", "none"].includes(eventRequestScopeFor(account, "events.requests.pdf"));
  const canConfirm = canMutateRequests && canOpenRequests && featureAllowed(account, "events.requests.workflow")
    && !["own", "team", "none"].includes(eventRequestScopeFor(account, "events.requests.workflow"));
  const canArchive = canMutateRequests && canArchiveRequests && canOpenRequests && featureAllowed(account, "events.requests.archive")
    && !["own", "team", "none"].includes(eventRequestScopeFor(account, "events.requests.archive"));
  const [openMenuId, setOpenMenuId] = useState(null);
  const [createEventOpen, setCreateEventOpen] = useState(false);
  const [events, setEvents] = useState(initialEvents);
  const [authorization, setAuthorization] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [todayKey, setTodayKey] = useState(() => initialTodayKey || dateKey(new Date()));
  const [chosenKey, setChosenKey] = useState(null);
  const selectedKey = chosenKey || todayKey;
  useEffect(() => {
    const syncToday = () => setTodayKey(dateKey(new Date()));
    syncToday();
    const timer = window.setInterval(syncToday, 30000);
    window.addEventListener("focus", syncToday);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", syncToday); };
  }, []);
  const [activeList, setActiveList] = useState("upcoming");
  const [search, setSearch] = useState("");
  // The persistent shell's HeaderSearch dispatches an input event both when
  // typing and when closing/clearing. Use the same bridge as the other pages.
  useEffect(() => {
    const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
    if (!input) return undefined;
    input.value = "";
    input.placeholder = "Search events...";
    const handle = event => setSearch(event.target.value || "");
    input.addEventListener("input", handle);
    return () => {
      input.removeEventListener("input", handle);
      input.value = "";
      input.placeholder = "Search";
    };
  }, []);
  const [activeEvent, setActiveEvent] = useState(null);
  const detailRequest = useRef(0);
  const [initialDetailTab, setInitialDetailTab] = useState("overview");
  const deepLinkOpened = useRef(false);
  const today = useMemo(() => localDay(todayKey) || startOfDay(), [todayKey]);
  const selectedDate = useMemo(() => localDay(selectedKey) || today, [selectedKey, today]);
  const scheduled = useMemo(() => events.filter(isScheduledEvent), [events]);
  const nextMonthHasEvents = useMemo(() => hasEventsNextMonth(selectedDate, scheduled), [selectedDate, scheduled]);
  const archived = useMemo(() => events.filter(event => event.isArchived), [events]);
  const upcoming = useMemo(() => scheduled.filter(event => endDate(event) && endDate(event) >= today).sort((a,b) => startDate(a) - startDate(b)), [scheduled,today]);
  const past = useMemo(() => events.filter(event => !event.isArchived && (eventConfirmation(event.status) === "cancelled" || (endDate(event) && endDate(event) < today))).sort((a,b) => (startDate(b)?.getTime() || 0) - (startDate(a)?.getTime() || 0)), [events,today]);
  const calendarDays = useMemo(() => calendarMonthDays(selectedDate), [selectedDate]);
  const lists = { upcoming, past, archived };
  const tabs = [
    { key: "upcoming", label: "Upcoming", icon: "calendar" },
    { key: "past", label: "Past", icon: "clock" },
    { key: "archived", label: "Archived", icon: "archive" },
  ].map(tab => ({ ...tab, label: `${tab.label} (${lists[tab.key].length})` }));
  const list = lists[activeList].filter(event => {
    if (activeList === "upcoming" && endDate(event) < selectedDate) return false;
    return [event.eventName,event.eventCode,event.organizationName,event.venueName,event.governorate,typeLabel(event)].map(lower).join(" ").includes(lower(search));
  });
  function selectDate(day) {
    setOpenMenuId(null);
    setChosenKey(dateKey(day));
    setActiveList(day < today ? "past" : "upcoming");
  }
  function goToToday() {
    setOpenMenuId(null);
    setTodayKey(dateKey(new Date()));
    setChosenKey(null);
    setActiveList("upcoming");
  }
  function changeList(key) {
    setOpenMenuId(null);
    setActiveList(key);
    if (key === "upcoming" && selectedDate < today) setChosenKey(null);
  }
  function shiftMonth(direction) {
    const target = shiftCalendarMonth(selectedDate, direction);
    if (target) selectDate(target);
  }
  async function openEventDetails(event, tab = "overview", { refresh = false, suppressSummary = false } = {}) {
    if (!event?.id) return;
    const requestId = ++detailRequest.current;
    setOpenMenuId(null);
    if (!refresh) { setInitialDetailTab(tab === "projects" ? "projects" : "overview"); if (!suppressSummary) setActiveEvent(event); }
    try {
      const body = await requestJson(`/next/api/events/${encodeURIComponent(event.id)}?${canOpenRequests ? "projectCards=1&" : "view=calendar&"}_ts=${Date.now()}`);
      if (body?.event && detailRequest.current === requestId) setActiveEvent(body.event);
    } catch { /* Keep the permitted summary visible. */ }
  }
  useEffect(() => {
    if (deepLinkOpened.current || typeof window === "undefined") return;
    deepLinkOpened.current = true;
    const params = new URLSearchParams(window.location.search);
    const eventId = params.get("event");
    const selected = events.find(item => item.id === eventId);
    if (selected || /^[0-9a-f-]{36}$/i.test(eventId || "")) void openEventDetails(selected || { id: eventId }, params.get("tab") === "projects" ? "projects" : "overview", { suppressSummary: !selected });
    // Only run once for legacy bookmark/notification deep links.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function openNewEvent() {
    if (!canCreatePending && !canCreateConfirmed) return;
    setOpenMenuId(null);
    setCreateEventOpen(true);
  }
  function afterEventCreated(event) {
    setCreateEventOpen(false);
    if (!event?.id) return;
    const { id } = event;
    const summary = { ...eventCalendarSummary(event),
      ...(canOpenRequests ? { expectedAttendees: event.expectedAttendees, venueName: event.venueName } : {}) };
    setEvents(current => [...current.filter(item => item.id !== id), summary]);
    const day = startDate(summary);
    if (day) selectDate(day);
    void openEventDetails(summary, "projects");
  }
  function beginConfirmation() {
    if (!activeEvent || !canConfirm || activeEvent.isArchived || eventConfirmation(activeEvent.status) !== "pending") return;
    setActionError("");
    setAuthorization({ title: "Confirm Event", eventId: activeEvent.id, password: "" });
  }
  function beginRequestAction(action, event = activeEvent) {
    const editLogistics = action === "edit-logistics";
    if (editLogistics) action = "edit";
    if (!event || event.isArchived || busy || !["edit", "cancel", "archive"].includes(action)) return;
    if (action === "edit" && !canEdit || action === "cancel" && (!canCancel || eventConfirmation(event.status) === "cancelled") || action === "archive" && !canArchive) return;
    setActionError("");
    if (action === "archive") {
      setConfirmation({ kind: "archive", eventId: event.id, title: "Archive event?", message: "This removes the event from the active calendar and keeps its record in Archived.", label: "Archive Event", danger: true });
      return;
    }
    setAuthorization({ intent: "request_action", action, editLogistics, eventId: event.id, title: action === "edit" ? "Edit Event" : "Cancel Event", password: "" });
  }
  async function authorizeConfirmation(e) {
    e.preventDefault();
    if (!authorization || busy) return;
    setBusy(true); setActionError("");
    try {
      const action = authorization.intent === "request_action" ? authorization.action : "";
      const verified = await requestJson("/next/api/events/admin/verify", {
        method: "POST",
        body: JSON.stringify(action
          ? { intent: "request_action", action, eventId: authorization.eventId, password: authorization.password }
          : { intent: "request_workflow", targetStatus: "in_progress", eventId: authorization.eventId, password: authorization.password }),
      });
      if (action === "edit") {
        try { window.sessionStorage.setItem(`erp.events.editAuth.${authorization.eventId}`, text(verified.authorizationToken)); } catch {}
        navigateWithinApp(`/next/events/new?edit=${encodeURIComponent(authorization.eventId)}${authorization.editLogistics ? "&step=logistics" : ""}`);
        setAuthorization(null);
        return;
      }
      if (action === "cancel") {
        setConfirmation({ kind: "cancel", eventId: authorization.eventId, token: verified.authorizationToken, title: "Cancel event?", message: "This event will be marked as Cancelled.", label: "Confirm Cancellation" });
      } else {
        setConfirmation({ kind: "confirm", eventId: authorization.eventId, token: verified.authorizationToken, title: "Confirm event?", message: "The event will move from Pending Confirmation to Confirmed.", label: "Confirm Event" });
      }
      setAuthorization(null);
    } catch (error) { setActionError(error.message); }
    finally { setBusy(false); }
  }
  async function confirmEvent() {
    if (!confirmation || busy) return;
    setBusy(true); setActionError("");
    try {
      const body = await requestJson("/next/api/events/mutations-direct", { method: "POST", body: JSON.stringify(confirmation.kind === "archive"
        ? { action: "archive-event", eventId: confirmation.eventId }
        : confirmation.kind === "cancel"
        ? { action: "request-action", requestAction: "cancel", eventId: confirmation.eventId, authorizationToken: confirmation.token }
        : { action: "workflow-transition", eventId: confirmation.eventId, targetStatus: "in_progress", authorizationToken: confirmation.token }) });
      if (!body.event?.id) throw new Error("The event could not be refreshed.");
      detailRequest.current++;
      setEvents(current => current.map(event => event.id === body.event.id ? { ...event, status: body.event.status, isArchived: body.event.isArchived } : event));
      // Only reopen details if the action originated from an open detail sheet.
      setActiveEvent(current => current?.id === body.event.id ? (confirmation.kind === "archive" ? null : body.event) : current);
      setConfirmation(null);
    } catch (error) { setActionError(error.message); setConfirmation(null); }
    finally { setBusy(false); }
  }
  return (
    <section className="events-shell events-calendar-shell agenda-v2" aria-label="Event management">
      {eventApprovalEnabled && <a className="secondary-button" href="/next/events-calendar/approval" style={{display:"flex",alignItems:"center",justifyContent:"center",gap:8,margin:"0 0 12px",padding:"12px 14px"}}><span aria-hidden="true" style={{fontSize:18,lineHeight:1}}>✓</span>Event approvals</a>}
      <div className="agenda-layout">
        <aside className="agenda-left">
          <section className="event-month-card" aria-label="Monthly event calendar">
            <header className="event-month-heading">
              <div className="event-month-title">
                <div className="event-month-today">
                  <button type="button" onClick={goToToday}>Today</button>
                  <span>{formatDate(today, { weekday: "short", day: "numeric", month: "short" })}</span>
                </div>
                <h2 aria-live="polite">{formatDate(selectedDate, { month: "long", year: "numeric" })}</h2>
              </div>
              <div className="event-month-nav">
                <button type="button" className="event-month-control" aria-label="Previous month" onClick={() => shiftMonth(-1)}
                  disabled={selectedDate.getFullYear() === CALENDAR_FIRST_YEAR && selectedDate.getMonth() === 0}><EventIcon name="chevron-left" /></button>
                <EventDateJump selectedDate={selectedDate} onJump={selectDate} />
                <button type="button" className={`event-month-control${nextMonthHasEvents ? " has-next-month-events" : ""}`}
                  aria-label="Next month" title={nextMonthHasEvents ? "Events scheduled next month" : "Next month"} onClick={() => shiftMonth(1)}
                  disabled={selectedDate.getFullYear() === CALENDAR_LAST_YEAR && selectedDate.getMonth() === 11}><EventIcon name="chevron-right" /></button>
              </div>
            </header>
            <div className="event-month-grid" aria-hidden="true">
              {["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(label => <span className="event-month-weekday" key={label}>{label}</span>)}
            </div>
            <div className="event-month-grid">
              {calendarDays.map(day => {
                const { count, states, frame } = calendarFrameForDay(events, day);
                const selected = sameDay(day, selectedDate);
                return <button type="button" key={dateKey(day)} className={`event-month-day${day.getMonth() === selectedDate.getMonth() ? "" : " is-outside"}`}
                  disabled={day.getFullYear() < CALENDAR_FIRST_YEAR || day.getFullYear() > CALENDAR_LAST_YEAR}
                  aria-pressed={selected} aria-current={sameDay(day,today) ? "date" : undefined}
                  aria-label={`${formatDate(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, ${count} ${count === 1 ? "event" : "events"}${states.length ? `, ${states.map(eventConfirmationLabel).join(", ")}` : ""}`}
                  onClick={() => selectDate(day)}>
                  <span className="event-month-number" data-event-frame={frame}>{day.getDate()}</span>
                </button>;
              })}
            </div>
          </section>
          {canCreatePending || canCreateConfirmed ? <EventsAddDock onCreate={openNewEvent} singleActionLabel="Add Event" /> : null}
        </aside>
        <section className="agenda-list event-month-list" aria-label="Event agenda">
          <ConnectedOrderStatusTabs tabs={tabs} active={activeList} onChange={changeList} label="Event history" panelId="eventsAgendaRows" compact />
          <div className="agenda-rows" id="eventsAgendaRows" role="tabpanel" aria-labelledby={`eventsAgendaRows-tab-${activeList}`} aria-live="polite">{list.length ? list.map(event => <article key={event.id} className={`agenda-row agenda-row--${eventConfirmation(event.status)}`}><button type="button" className="agenda-row-open" onClick={() => openEventDetails(event)}><span className="agenda-row-date"><small>{formatDate(startDate(event),{weekday:"short"})}</small><strong>{formatDate(startDate(event),{day:"2-digit",month:"short"})}</strong></span><span className="agenda-row-main"><strong>{event.eventName || "Untitled Event"}</strong><span><span><EventIcon name="map-pin"/>{[event.organizationName, event.governorate].filter(Boolean).join(" · ") || "Location to be confirmed"}</span>{event.expectedAttendees != null ? <span><EventIcon name="user"/>{event.expectedAttendees} Attendees</span> : null}</span></span><StatusPill status={event.status}/></button><EventCardActions event={event} canEdit={canEdit} canArchive={canArchive} canExport={canExport} busy={busy} open={openMenuId === event.id} onToggle={() => setOpenMenuId(current => current === event.id ? null : event.id)} onClose={() => setOpenMenuId(null)} onAction={beginRequestAction}/></article>) : <div className="agenda-empty"><EventIcon name="calendar"/><strong>{search ? "No matching events" : `No ${activeList} events`}</strong><span>{search ? "Try changing your search." : "Events will appear here when available."}</span></div>}</div>
        </section>
      </div>
      {createEventOpen && (canCreatePending || canCreateConfirmed) ? <EventRequestFormClient
        account={account} initialEvents={scheduled} initialStartDate={selectedKey}
        creationStatus={canCreatePending ? "pending" : "confirmed"}
        sheet={{ canChooseConfirmed: canCreatePending && canCreateConfirmed, onClose: () => setCreateEventOpen(false), onCreated: afterEventCreated }}
      /> : null}
      {!createEventOpen && !authorization && !confirmation ? <DetailsModal busy={busy} event={activeEvent} initialTab={initialDetailTab} canPlanStaffing={canPlanStaffing && featureAllowed(account, "events.team.view") && featureAllowed(account, "events.team.attendance_manage")} canAddStation={canEdit} stationNeedsPassword={!canArchiveRequests} canEditLogistics={canEdit} refreshDetails={() => openEventDetails(activeEvent, initialDetailTab, { refresh: true })} canOpenRequests={canOpenRequests} canViewStaffing={featureAllowed(account, "events.team.view")} canViewPayouts={featureAllowed(account, "events.team.payout_view")} canCancel={canCancel} canConfirm={canConfirm} onConfirmEvent={beginConfirmation} onRequestAction={beginRequestAction} onClose={() => {detailRequest.current++;setActiveEvent(null);setActionError("");}} /> : null}
      {authorization ? <AuthorizationModal authorization={authorization} busy={busy} error={actionError} onClose={() => { if (!busy) {setAuthorization(null);setActionError("");} }} onPassword={password=>setAuthorization(current=>({...current,password}))} onSubmit={authorizeConfirmation}/> : null}
      {confirmation ? <ConfirmationModal confirmation={confirmation} busy={busy} onClose={() => {if(!busy)setConfirmation(null);}} onConfirm={confirmEvent}/> : null}
      {actionError && !authorization ? <div className="agenda-action-error" role="alert">{actionError}<button type="button" aria-label="Dismiss error" onClick={()=>setActionError("")}>×</button></div> : null}
    </section>
  );
}
