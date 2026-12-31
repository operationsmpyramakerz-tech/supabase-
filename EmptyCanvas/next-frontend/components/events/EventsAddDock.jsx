"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import EventIcon from "./EventIcon";

// Keep the existing authorized navigation list intact. The separate creation
// rail is a portal into the real dock, mounted by the authorized page.
export default function EventsAddDock({ onCreate, canConfirm, canCreatePending = true, memberOptions, componentOptions, singleActionLabel, actionOptions, actionLabel = "Add", actionPresentation = "list", dockOnly = false }) {
  const isAction = Array.isArray(actionOptions);
  const isCircularAction = isAction && actionPresentation === "circles";
  const isComponent = Array.isArray(componentOptions);
  const isMember = Array.isArray(memberOptions);
  const noun = isComponent ? "component" : isMember ? "member" : "event";
  const addLabel = isAction ? actionLabel : isComponent ? "Add event component" : isMember ? "Add Member" : "Add New Event";
  const [host, setHost] = useState(null);
  const [open, setOpen] = useState(false);
  const [showCircularFallback, setShowCircularFallback] = useState(false);
  const panelId = useId();
  const rail = useRef(null);
  const trigger = useRef(null);

  useLayoutEffect(() => {
    let currentHost = null;
    const syncHost = () => {
      const candidate = document.querySelector(".classic-app-shell > .sidebar.mobile-dock-structured-host > .sidebar-nav");
      // Wait for ClassicMobileDockStructure to finish moving the original
      // navigation items into their independent rails.
      const next = candidate?.querySelector(":scope > .mobile-dock-home-rail")
        && candidate?.querySelector(":scope > .mobile-dock-pages-clip") ? candidate : null;
      if (currentHost === next) return;
      currentHost = next;
      setHost(next);
      setOpen(false);
    };
    syncHost();
    // Handles persistent-shell swaps and initial hydration ordering. It does
    // not move, clone, or modify any existing navigation element.
    const observer = new MutationObserver(syncHost);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    if (!host) return;
    const clip = host.querySelector(":scope > .mobile-dock-pages-clip");
    if (!clip) return;
    let frame = 0;
    const revealActive = () => {
      const active = clip.querySelector(".nav-link.active");
      if (!active) return;
      const bounds = clip.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      // Reflowing to three rails can shrink the middle one. Keep the selected
      // page visible, but do not recenter or interfere with manual swipes.
      if (item.left < bounds.left + 5) clip.scrollLeft -= bounds.left + 5 - item.left;
      else if (item.right > bounds.right - 5) clip.scrollLeft += item.right - bounds.right + 5;
      clip.dispatchEvent(new Event("scroll"));
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(revealActive);
    };
    schedule();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    observer?.observe(clip);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [host]);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event) => {
      if (!rail.current?.contains(event.target)) setOpen(false);
    };
    const dismissEscape = (event) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    const dismissScroll = (event) => { if (!isComponent || !rail.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("pointerdown", dismissOutside, true);
    // Keyboard navigation leaving the chooser also restores the sharp page.
    document.addEventListener("focusin", dismissOutside, true);
    document.addEventListener("keydown", dismissEscape);
    // When the dock slides away on scroll, never leave a stale flyout open.
    document.addEventListener("scroll", dismissScroll, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
      document.removeEventListener("keydown", dismissEscape);
      document.removeEventListener("scroll", dismissScroll, true);
    };
  }, [open, host, isComponent]);

  // Users Center uses a sidebar-only Add control. Give the persistent dock
  // time to mount before offering the inline fallback on unusual hosts.
  useEffect(() => {
    if (!isCircularAction || host) {
      setShowCircularFallback(false);
      return;
    }
    const timer = window.setTimeout(() => setShowCircularFallback(true), 800);
    return () => window.clearTimeout(timer);
  }, [host, isCircularAction]);

  const choose = (status) => {
    if (isAction && !actionOptions.some(option => option.key === status)) return;
    if (!isAction && !isComponent && !isMember && ((status === "confirmed" && !canConfirm) || (status === "pending" && !canCreatePending))) return;
    setOpen(false);
    onCreate(status);
  };

  const panel = singleActionLabel ? null : (
    <div className={`events-add-menu${isComponent ? " events-add-menu--components" : ""}${isCircularAction ? " events-add-menu--circles" : ""}`} id={panelId} role="group" aria-label={isAction ? actionLabel : isComponent ? "Add component type" : isMember ? "Add member role" : "Add event type"}
      data-open={open} aria-hidden={!open} inert={!open}>
      {isAction ? actionOptions.map(({ key, label, icon }) => (
        <button type="button" key={key} className="events-add-menu__choice" aria-label={label} title={isCircularAction ? label : undefined} onClick={() => choose(key)}>
          <span className="events-add-menu__icon"><EventIcon name={icon} /></span>
          {!isCircularAction ? <strong>{label}</strong> : null}
        </button>
      )) : isComponent ? componentOptions.map(({ key, label, icon }) => (
        <button type="button" key={key} className="events-add-menu__choice" onClick={() => choose(key)}>
          <span className="events-add-menu__icon is-component"><EventIcon name={icon} /></span>
          <strong>{label}</strong>
        </button>
      )) : isMember ? memberOptions.map(({ key, label, icon }) => (
        <button type="button" key={key} className="events-add-menu__choice" onClick={() => choose(key)}>
          <span className={`events-add-menu__icon is-team-${key}`}><EventIcon name={icon} /></span>
          <strong>{label}</strong>
        </button>
      )) : <>
      <button type="button" className="events-add-menu__choice" disabled={!canConfirm}
        title={canConfirm ? undefined : "Create Event (Confirmed) permission is required"}
        onClick={() => choose("confirmed")}>
        <span className="events-add-menu__icon is-confirmed"><EventIcon name="check-circle" /></span>
        <strong>Confirmed Event</strong>
      </button>
      <button type="button" className="events-add-menu__choice" disabled={!canCreatePending}
        title={canCreatePending ? undefined : "Create event request permission is required"} onClick={() => choose("pending")}>
        <span className="events-add-menu__icon is-pending"><EventIcon name="clock" /></span>
        <strong>Pending Confirmation</strong>
      </button>
      </>}
    </div>
  );

  // Calendar creation lives exclusively in the sidebar. The dock host is
  // discovered after hydration; rendering an inline fallback in that interval
  // flashes the obsolete orange button on the page.
  if (!host && (dockOnly || (isCircularAction && !showCircularFallback))) return null;
  if (!host) return (
    <div className="events-add-inline" ref={rail}>
      <button type="button" className="agenda-add" ref={trigger} aria-expanded={singleActionLabel ? undefined : open}
        aria-controls={singleActionLabel ? undefined : panelId} onClick={() => singleActionLabel ? onCreate() : setOpen(value => !value)}>
        <EventIcon name="plus-circle" />{singleActionLabel || addLabel}
      </button>
      {panel}
    </div>
  );

  return createPortal(
    <div className="events-add-dock" ref={rail}>
      <button
        className="events-add-dock__trigger"
        type="button"
        ref={trigger}
        aria-label={singleActionLabel || (isAction ? (open ? "Close add menu" : actionLabel) : open ? `Close add ${noun} menu` : isComponent ? "Add event component" : isMember ? "Add member" : "Add new event")}
        aria-expanded={singleActionLabel ? undefined : open}
        aria-controls={singleActionLabel ? undefined : panelId}
        onClick={() => singleActionLabel ? onCreate() : setOpen(previous => !previous)}
      >
        <span className="events-add-dock__accent"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 4v16M4 12h16" /></svg></span>
      </button>
      {panel}
    </div>,
    host,
  );
}
