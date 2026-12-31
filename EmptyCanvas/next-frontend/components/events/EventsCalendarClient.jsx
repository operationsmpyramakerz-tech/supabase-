"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import UnifiedOrderCreatorPopover, { creatorPopoverPlacement } from "../orders/UnifiedOrderCreatorPopover";
import EventIcon from "./EventIcon";
import { eventClockParts, formatEventClock } from "../../lib/event-time-display.cjs";
import EventsAddDock from "./EventsAddDock";
import EventRequestFormClient from "./EventRequestFormClient";
import EventDateJump from "./EventDateJump";
import EventWeekSwipe from "./EventWeekSwipe";
import ConnectedOrderStatusTabs from "../orders/ConnectedOrderStatusTabs";
import { ConfirmationModal, EventsDetailsModal } from "./EventsDialogs";
import { featureAllowed } from "../../lib/feature-permissions-registry";
import { eventRequestCardAllowed, eventRequestScopeFor } from "../../lib/event-request-scope.mjs";
import { eventCalendarSummary } from "../../lib/events-read-policy";
import { eventConfirmation, eventConfirmationLabel } from "../../lib/event-confirmation.mjs";
import { localDay, startOfDay, dateKey, sameDay, startDate, endDate, calendarMonthCells, isScheduledEvent, calendarWeekDays, shiftCalendarWeek, CALENDAR_FIRST_YEAR, CALENDAR_LAST_YEAR } from "../../lib/event-calendar-dates.mjs";

import { eventTicketDates, eventTicketState } from "../../lib/event-ticket.mjs";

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

function eventLocationUrl(value) {
  try {
    const url = new URL(text(value));
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

function EventTicket({ event, onOpen, onCreator, creatorOpen, canOpenLocation }) {
  const hasCreator = Boolean(onCreator && event.hasCreator);
  const date = eventTicketDates(event);
  const status = eventTicketState(event.status);
  const clock = eventClockParts(date.time);
  const name = text(event.eventName) || "Untitled Event";
  const code = text(event.eventCode) || "—";
  const type = typeLabel(event);
  const governorate = text(event.governorate) || "—";
  const mapUrl = canOpenLocation ? eventLocationUrl(event.locationUrl) : "";
  return <article className="event-ticket" data-ticket-tone={status.tone}>
    <span className="event-ticket-clock">
      {clock ? <time dateTime={date.time} aria-label={`Starts at ${formatEventClock(date.time)}, Cairo time`}><span>{clock.hour}:{clock.minute}</span><small>{clock.period}</small></time> : <span aria-label="Start time not set">—</span>}
    </span>
    <div className={`event-ticket-card${hasCreator ? " event-ticket-card--with-creator" : ""}`}>
    <div className="event-ticket-surface">
      <button type="button" className="event-ticket-open" onClick={onOpen}
        aria-label={`Open event: ${name}, ${code}, ${type}, ${status.label}`} />
      <span className="event-ticket-date">
        <small>{date.period}</small>
        <strong className={date.wide ? "is-wide" : undefined}>{date.dates}</strong>
        {date.days && <small>{date.days}</small>}
      </span>
      <span className="event-ticket-body">
        <strong>{name}</strong>
        <span className="event-ticket-code">{code}</span>
        <span className="event-ticket-meta event-ticket-key-data">
          <span className="event-ticket-type">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v4a3 3 0 0 0 0 6v4H4v-4a3 3 0 0 0 0-6z"/></svg>
            <span>{type}</span>
          </span>
          {mapUrl ? <a className="event-ticket-location" href={mapUrl} target="_blank" rel="noopener noreferrer"
            aria-label={`Open event location: ${governorate}`} title="Open location">
            <EventIcon name="map-pin" /><span>{governorate}</span>
          </a> : <span className="event-ticket-location"><EventIcon name="map-pin" /><span>{governorate}</span></span>}
        </span>
      </span>
      <span className="event-ticket-seam" aria-hidden="true" />
      <span className="event-ticket-notch event-ticket-notch--top" aria-hidden="true" />
      <span className="event-ticket-notch event-ticket-notch--bottom" aria-hidden="true" />
    </div>
    {hasCreator && <button type="button" className="co-creator-btn event-ticket-creator"
      aria-label={event.requesterName ? `View creator: ${event.requesterName}` : "View creator"}
      title="Creator" aria-haspopup="dialog" aria-expanded={creatorOpen} onClick={e => onCreator(e.currentTarget, event)}><EventIcon name="user" /></button>}
    </div>
  </article>;
}

function EventCreatorPopover({ creator, onClose }) {
  const [details, setDetails] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/next/api/events/${encodeURIComponent(creator.id)}?creator=1`, {
      credentials: "include", cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error("Creator unavailable");
      const body = await response.json();
      if (!controller.signal.aborted) setDetails({ name:body.name, profile:body.profile, error:!body.profile || !["department","position","email","phone","photoUrl"].some(key => body.profile[key]) });
    }).catch(() => {
      if (!controller.signal.aborted) setDetails({ error:true });
    });
    return () => controller.abort();
  }, [creator.id]);
  return createPortal(<UnifiedOrderCreatorPopover onClose={onClose} state={{
    loading: !details, name: details?.name || creator.name, profile: details?.profile, error: details?.error,
    placement: creator.placement, hideFiles:true,
  }} />, document.body);
}

function DetailsModal({ event, canOpenRequests, canViewStaffing, canViewPayouts, canCancel, canConfirm, onUpdateStatus, onRequestAction, onClose, busy, ...planning }) {
  return <EventsDetailsModal {...planning} event={event} calendarMode canOpenRequests={canOpenRequests} canViewStaffing={canViewStaffing} canViewPayouts={canViewPayouts} canCancel={canCancel} canWorkflow={canConfirm} onUpdateStatus={onUpdateStatus} onRequestAction={onRequestAction} onClose={onClose} busy={busy} />;
}

export default function EventsCalendarClient({ account, initialEvents = [], canMutateRequests = false, canArchiveRequests = false, eventScopePolicy = null, canPlanStaffing = false, initialTodayKey }) {
  const access = useMemo(() => allowedSet(account), [account]);
  const hasRequestPage = access.has("event requests") && featureAllowed(account, "events.requests.view");
  const canCreatePending = hasRequestPage && canMutateRequests && featureAllowed(account, "events.requests.create");
  const canCreateConfirmed = hasRequestPage && featureAllowed(account, "events.requests.create_confirmed");
  const canOpenRequests = access.has("event requests") && featureAllowed(account, "events.requests.view")
    && !["own", "team", "none"].includes(eventRequestScopeFor(account, "events.requests.view"));
  const canEventAction = (action, event) => Boolean(event?.id) && canMutateRequests && canOpenRequests
    && featureAllowed(account, `events.requests.${action}`, { legacyAllowed:false }) && eventRequestCardAllowed(eventScopePolicy, action, event);
  const canCancel = canMutateRequests && canOpenRequests && featureAllowed(account, "events.requests.cancel", { legacyAllowed:canArchiveRequests });
  const canExport = canOpenRequests && featureAllowed(account, "events.requests.pdf")
    && !["own", "team", "none"].includes(eventRequestScopeFor(account, "events.requests.pdf"));
  const canConfirm = canMutateRequests && canOpenRequests && featureAllowed(account, "events.requests.workflow", { legacyAllowed:canArchiveRequests })
    && !["own", "team", "none"].includes(eventRequestScopeFor(account, "events.requests.workflow"));
  const [createEventOpen, setCreateEventOpen] = useState(false);
  const [editEvent, setEditEvent] = useState(null);
  const [events, setEvents] = useState(initialEvents);
  const [confirmation, setConfirmation] = useState(null);
  const [creator, setCreator] = useState(null);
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
  const week = useMemo(() => calendarWeekDays(selectedDate), [selectedDate]);
  const weekStart = week[0];
  const selectedDayNumber = selectedDate.getDate();
  const selectedMonthAndYear = `${formatDate(selectedDate, { month: "short" })} ${selectedDate.getFullYear()}`;
  const selectedDateLabel = `${selectedDayNumber} ${selectedMonthAndYear}`;
  const archived = useMemo(() => events.filter(event => event.isArchived), [events]);
  const upcoming = useMemo(() => scheduled.filter(event => endDate(event) && endDate(event) >= today)
    .sort((a,b) => startDate(a) - startDate(b) || eventTicketDates(a).time.localeCompare(eventTicketDates(b).time)), [scheduled,today]);
  const past = useMemo(() => events.filter(event => !event.isArchived && (eventConfirmation(event.status) === "cancelled" || (endDate(event) && endDate(event) < today))).sort((a,b) => (startDate(b)?.getTime() || 0) - (startDate(a)?.getTime() || 0)), [events,today]);
  const calendarDays = useMemo(() => calendarMonthCells(events, week), [events, week]);
  const adjacentWeeks = useMemo(() => [-1, 1].map(direction => {
    const selected = shiftCalendarWeek(selectedDate, direction);
    return selected ? { selected, days: calendarMonthCells(events, calendarWeekDays(selected)) } : null;
  }), [events, selectedDate]);
  function renderWeekPreview(preview) {
    if (!preview) return null;
    return <div className="event-month-grid event-month-dates">
      {preview.days.map(({ day, frame }) => <div key={dateKey(day)} className="event-month-day"
        data-preview-today={sameDay(day,today) ? "true" : undefined}
        data-preview-selected={sameDay(day, preview.selected) ? "true" : undefined}>
        <span className="event-month-weekday">{formatDate(day, { weekday: "short" })}</span>
        <span className="event-month-number" data-event-frame={frame}>{day.getDate()}</span>
      </div>)}
    </div>;
  }
  // Both Upcoming and Past show the complete timeline; the week strip is
  // for browsing dates and calendar markers, not restricting the list.
  const lists = { upcoming, past, archived };
  const tabs = [
    { key: "upcoming", label: "Upcoming", icon: "calendar" },
    { key: "past", label: "Past", icon: "clock" },
    { key: "archived", label: "Archived", icon: "archive" },
  ].map(tab => ({ ...tab, label: `${tab.label} (${lists[tab.key].length})` }));
  const list = lists[activeList].filter(event => {
    return [event.eventName,event.eventCode,event.organizationName,event.venueName,event.governorate,typeLabel(event)].map(lower).join(" ").includes(lower(search));
  });
  function selectDate(day) {
    setChosenKey(dateKey(day));
    setActiveList(day < today ? "past" : "upcoming");
  }
  function goToToday() {
    setTodayKey(dateKey(new Date()));
    setChosenKey(null);
    setActiveList("upcoming");
  }
  function changeList(key) {
    setActiveList(key);
  }
  function shiftWeek(direction) {
    const target = shiftCalendarWeek(selectedDate, direction);
    if (target) selectDate(target);
  }
  async function openEventDetails(event, tab = "overview", { refresh = false, suppressSummary = false, openEditor = false } = {}) {
    if (!event?.id) return;
    if (!refresh) setCreator(null);
    const requestId = ++detailRequest.current;
    if (!refresh) { setInitialDetailTab(tab === "projects" ? "projects" : "overview"); if (!suppressSummary) setActiveEvent(event); }
    try {
      const body = await requestJson(`/next/api/events/${encodeURIComponent(event.id)}?${canOpenRequests ? "projectCards=1&" : "view=calendar&"}_ts=${Date.now()}`);
      if (body?.event && detailRequest.current === requestId) {
        setActiveEvent(body.event);
        if (openEditor && !body.event.isArchived && canEventAction("edit", body.event)) setEditEvent(body.event);
      }
    } catch { /* Keep the permitted summary visible. */ }
  }
  useEffect(() => {
    if (deepLinkOpened.current || typeof window === "undefined") return;
    deepLinkOpened.current = true;
    const params = new URLSearchParams(window.location.search);
    const eventId = params.get("event");
    const selected = events.find(item => item.id === eventId);
    if (selected || /^[0-9a-f-]{36}$/i.test(eventId || "")) void openEventDetails(selected || { id: eventId }, params.get("tab") === "projects" ? "projects" : "overview", { suppressSummary: !selected, openEditor: params.get("edit") === "1" });
    // Only run once for legacy bookmark/notification deep links.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function openNewEvent() {
    if (!canCreatePending && !canCreateConfirmed) return;
    setCreateEventOpen(true);
  }
  function afterEventCreated(event) {
    setCreateEventOpen(false);
    if (!event?.id) return;
    const { id } = event;
    const summary = { ...eventCalendarSummary(event),
      ...(canOpenRequests ? { expectedAttendees: event.expectedAttendees, venueName: event.venueName, requesterName:event.requesterName, createdByUserId:event.createdByUserId,
        hasCreator:Boolean(event.createdByUserId || event.requesterName) } : {}) };
    setEvents(current => [...current.filter(item => item.id !== id), summary]);
    const day = startDate(summary);
    if (day) selectDate(day);
    void openEventDetails(summary, "projects");
  }
  function afterEventUpdated(event) {
    if (!event?.id || event.id !== editEvent?.id) return;
    detailRequest.current++;
    setEditEvent(null);
    const summary = { ...eventCalendarSummary(event), expectedAttendees:event.expectedAttendees,
      venueName:event.venueName, requesterName:event.requesterName, createdByUserId:event.createdByUserId,
      hasCreator:Boolean(event.createdByUserId || event.requesterName) };
    setEvents(current => current.some(item => item.id === event.id)
      ? current.map(item => item.id === event.id ? { ...item, ...summary } : item)
      : [...current, summary]);
    setActiveEvent(current => ({ ...current, ...event }));
    const day = startDate(event);
    if (day) selectDate(day);
    void openEventDetails(event, initialDetailTab, { refresh:true });
  }
  async function openEditor(event) {
    const requestId = ++detailRequest.current;
    setBusy(true);
    setActionError("");
    try {
      // Always hydrate from the authorized detail endpoint; never prefill from a
      // summary with omitted contact/audience fields.
      const body = await requestJson(`/next/api/events/${encodeURIComponent(event.id)}?projectCards=1&_ts=${Date.now()}`);
      if (detailRequest.current !== requestId) return;
      if (body.event?.id !== event.id || body.event.isArchived || !canEventAction("edit", body.event))
        throw new Error("This event is no longer available for editing.");
      setActiveEvent(body.event);
      setEditEvent(body.event);
    } catch (error) { if (detailRequest.current === requestId) setActionError(error.message); }
    finally { setBusy(false); }
  }
  async function updateStatus(event, targetStatus) {
    const currentStatus = eventConfirmation(event?.status);
    const expectedStatus = currentStatus === "pending" ? "submitted" : event?.status;
    const allowed = targetStatus === "in_progress" ? canConfirm && ["submitted", "cancelled"].includes(expectedStatus)
      : targetStatus === "completed" ? canConfirm && ["submitted", "in_progress", "cancelled"].includes(expectedStatus)
      : targetStatus === "cancelled" ? canCancel && ["submitted", "in_progress", "completed"].includes(expectedStatus) : false;
    if (!event || event.isArchived || busy || !allowed) return;
    setBusy(true); setActionError("");
    try {
      const body = await requestJson("/next/api/events/mutations-direct", { method: "POST",
        body: JSON.stringify({ action:"calendar-status", eventId:event.id, targetStatus, expectedStatus }),
      });
      if (body.event?.id !== event.id) throw new Error("The event status could not be refreshed.");
      applyEventStatus(body.event);
    } catch (error) { setActionError(error.message); }
    finally { setBusy(false); }
  }
  function applyEventStatus(updated, archived = false, deleted = false) {
    detailRequest.current++;
    const patch = event => ({ ...event, status: updated.status, isArchived: updated.isArchived });
    setEvents(current => deleted ? current.filter(event => event.id !== updated.id)
      : current.map(event => event.id === updated.id ? patch(event) : event));
    setActiveEvent(current => current?.id === updated.id ? (archived || deleted ? null : patch(current)) : current);
  }
  function beginRequestAction(action, event = activeEvent) {
    if (!event || busy || (event.isArchived && action !== "delete") || !["edit", "cancel", "archive", "delete"].includes(action)) return;
    if (action === "cancel" ? !canCancel || eventConfirmation(event.status) === "cancelled" : !canEventAction(action, event)) return;
    setActionError("");
    if (action === "archive") {
      setConfirmation({ kind:"archive", eventId:event.id, title:`Archive ${event.eventCode || "event"}?`, message:"The event will move to Archived. Its details and history will be kept.", label:"Archive", danger:false });
      return;
    }
    if (action === "delete") {
      setConfirmation({ kind:"delete", eventId:event.id, title:`Delete ${event.eventCode || "event"}?`, message:"This removes the event from the calendar and Archived. Its records are retained for audit.", label:"Delete", danger:true });
      return;
    }
    if (action === "cancel") {
      setConfirmation({ kind:"cancel", event, title:"Cancel event?", message:"This event will be marked as Cancelled.", label:"Confirm Cancellation", danger:true });
      return;
    }
    void openEditor(event);
  }
  async function submitConfirmation() {
    if (!confirmation || busy) return;
    if (confirmation.kind === "cancel") {
      setConfirmation(null);
      await updateStatus(confirmation.event, "cancelled");
      return;
    }
    setBusy(true); setActionError("");
    try {
      const removing = confirmation.kind === "delete";
      const body = await requestJson("/next/api/events/mutations-direct", { method:"POST",
        body: JSON.stringify({ action: removing ? "delete-event" : "archive-event", eventId: confirmation.eventId }),
      });
      if (body.event?.id !== confirmation.eventId) throw new Error("The event could not be refreshed.");
      applyEventStatus(body.event, !removing, removing);
      setConfirmation(null);
    } catch (error) { setActionError(error.message); if (!["delete", "archive"].includes(confirmation.kind)) setConfirmation(null); }
    finally { setBusy(false); }
  }
  return (
    <section className="events-shell events-calendar-shell agenda-v2" aria-label="Event management">
      <div className="agenda-layout">
        <aside className="agenda-left">
          <section className="event-month-card event-week-strip" aria-label="Weekly event calendar">
            <header className="event-month-heading">
              <div className="event-month-title">
                <h2 aria-live="polite" aria-atomic="true"><button type="button" className="event-week-today" onClick={goToToday}
                  aria-label={`${selectedDateLabel}. Return to today`} title="Return to today">
                  <span className="event-week-heading-day">{selectedDayNumber}</span>{" "}{selectedMonthAndYear}
                </button></h2>
              </div>
              <div className="event-month-nav">
                <EventDateJump selectedDate={selectedDate} today={today} events={events} onJump={selectDate} />
              </div>
            </header>
            <EventWeekSwipe weekKey={dateKey(weekStart)} onShift={shiftWeek}
              previous={renderWeekPreview(adjacentWeeks[0])} next={renderWeekPreview(adjacentWeeks[1])}>
              <div className="event-month-grid event-month-dates">
                {calendarDays.map(({ day, count, states, frame }) => {
                  const selected = sameDay(day, selectedDate);
                  return <button type="button" key={dateKey(day)} className="event-month-day"
                    disabled={day.getFullYear() < CALENDAR_FIRST_YEAR || day.getFullYear() > CALENDAR_LAST_YEAR}
                    aria-pressed={selected} aria-current={sameDay(day,today) ? "date" : undefined}
                    aria-label={`${formatDate(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, ${count} ${count === 1 ? "event" : "events"}${states.length ? `, ${states.map(eventConfirmationLabel).join(", ")}` : ""}`}
                    onClick={() => selectDate(day)}>
                    <span className="event-month-weekday" aria-hidden="true">{formatDate(day, { weekday: "short" })}</span>
                    <span className="event-month-number" data-event-frame={frame}>{day.getDate()}</span>
                  </button>;
                })}
              </div>
            </EventWeekSwipe>
          </section>
          {canCreatePending || canCreateConfirmed ? <EventsAddDock onCreate={openNewEvent} singleActionLabel="Add Event" dockOnly /> : null}
        </aside>
        <section className="agenda-list event-month-list" aria-label="Event agenda">
          <ConnectedOrderStatusTabs tabs={tabs} active={activeList} onChange={changeList} label="Event history" panelId="eventsAgendaRows" fill />
          <div className="agenda-rows" id="eventsAgendaRows" role="tabpanel" aria-labelledby={`eventsAgendaRows-tab-${activeList}`} aria-live="polite">
            {list.length ? list.map(event => <EventTicket key={event.id} event={event} canOpenLocation={canOpenRequests} onOpen={() => openEventDetails(event)} creatorOpen={creator?.id === event.id} onCreator={canOpenRequests ? (anchor, item) => {
              const placement = creatorPopoverPlacement(anchor);
              setCreator(current => current?.id === item.id ? null : { id:item.id, name:item.requesterName, placement });
            } : undefined} />)
              : <div className="agenda-empty"><EventIcon name="calendar"/><strong>{search ? "No matching events" : `No ${activeList} events`}</strong><span>{search ? "Try changing your search." : "No events in this view."}</span></div>}
          </div>
        </section>
      </div>
      {createEventOpen && (canCreatePending || canCreateConfirmed) ? <EventRequestFormClient
        account={account} initialEvents={scheduled} initialStartDate={selectedKey}
        creationStatus={canCreatePending ? "pending" : "confirmed"}
        sheet={{ canChooseConfirmed: canCreatePending && canCreateConfirmed, onClose: () => setCreateEventOpen(false), onCreated: afterEventCreated }}
      /> : null}
      {editEvent && canEventAction("edit", editEvent) ? <EventRequestFormClient
        key={editEvent.id} account={account} initialEvent={editEvent} initialEvents={scheduled}
        sheet={{ onClose: () => setEditEvent(null), onUpdated: afterEventUpdated }}
      /> : null}
      {!createEventOpen && !editEvent && !confirmation ? <DetailsModal busy={busy} statusError={actionError} onDismissStatusError={() => setActionError("")} event={activeEvent} initialTab={initialDetailTab} canPlanStaffing={canPlanStaffing && featureAllowed(account, "events.team.view") && featureAllowed(account, "events.team.attendance_manage")} canAddStation={canMutateRequests && canOpenRequests && featureAllowed(account, "events.requests.edit")} stationNeedsPassword={!canArchiveRequests} canEdit={canEventAction("edit", activeEvent)} canExport={canExport} canArchive={canEventAction("archive", activeEvent)} canDelete={canEventAction("delete", activeEvent)} refreshDetails={() => openEventDetails(activeEvent, initialDetailTab, { refresh: true })} canOpenRequests={canOpenRequests} canViewStaffing={featureAllowed(account, "events.team.view")} canViewPayouts={featureAllowed(account, "events.team.payout_view")} canCancel={canCancel} canConfirm={canConfirm} onUpdateStatus={targetStatus => updateStatus(activeEvent, targetStatus)} onRequestAction={beginRequestAction} onClose={() => {detailRequest.current++;setActiveEvent(null);setActionError("");}} /> : null}
      {confirmation ? <ConfirmationModal confirmation={confirmation} busy={busy} error={actionError} onClose={() => {if(!busy){setConfirmation(null);setActionError("");}}} onConfirm={submitConfirmation}/> : null}
      {creator && canOpenRequests && <EventCreatorPopover key={creator.id} creator={creator} onClose={() => setCreator(null)} />}
      {actionError && !activeEvent && !confirmation ? <div className="agenda-action-error" role="alert">{actionError}<button type="button" aria-label="Dismiss error" onClick={()=>setActionError("")}>×</button></div> : null}
    </section>
  );
}
