"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ClassicOrderIcon from "./ClassicOrderIcon";
import { ORDER_HISTORY_ACTIONS, historyEvents } from "../../lib/order-history-policy.mjs";
import styles from "./OrderHistoryTimeline.module.css";

export function HistoryIcon() {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 12a9 9 0 1 1 2.64 6.36M3 6v6h6"/><path d="M12 7v5l3 2"/>
  </svg>;
}

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hour12: false,
});

function EventCard({ event }) {
  const [label, icon, tone] = ORDER_HISTORY_ACTIONS[event.action];
  const at = new Date(event.at);
  return <>
    <span className={styles.branch} aria-hidden="true"/>
    <div className={styles.node} aria-hidden="true" data-tone={tone}><ClassicOrderIcon name={icon}/></div>
    <article className={styles.eventCard} data-tone={tone}>
      <span className={styles.eventLabel}>{label}</span>
      <span className={styles.actor}>
        <ClassicOrderIcon name="user"/>
        <span>{event.actor?.trim() || (event.action === "invalidated" ? "System" : "User not recorded")}</span>
      </span>
      {event.at ? <time dateTime={event.at}><span>{dateFormat.format(at)}</span><strong>{timeFormat.format(at)}</strong></time> :
        <span className={styles.unknownDate}>Date &amp; time not recorded</span>}
    </article>
  </>;
}

export default function OrderHistoryTimeline({ number, label, onClose, referralId, audience = "operations" }) {
  const [payload, setPayload] = useState(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const dialog = useRef(null);
  const close = useRef(null);

  useEffect(() => {
    const el = document.activeElement;
    close.current?.focus();
    return () => { if (el instanceof HTMLElement && el.isConnected) el.focus(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setPayload(null);
    setError("");
    async function load() {
      try {
        const path = audience === "procurement" ? "/next/api/orders/procurement/detail"
          : audience === "warehouse" ? "/next/api/orders/warehouse/history"
          : audience === "accounts" ? "/next/api/orders/accounts/history"
          : audience === "current" ? "/next/api/orders/current/history"
          : audience === "review" ? "/next/api/orders/review/history" : "/next/api/orders/operations/history";
        const params = audience === "procurement" ? new URLSearchParams({view:"history",referralId}) : new URLSearchParams({number});
        const response = await fetch(`${path}?${params}`, {
          cache: "no-store", credentials: "same-origin", signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || !Array.isArray(data?.events)) throw new Error(data?.error || "Unable to load order history.");
        if (!controller.signal.aborted) setPayload(data);
      } catch (err) {
        if (!controller.signal.aborted) setError(err?.message || "Unable to load order history.");
      }
    }
    load();
    return () => controller.abort();
  }, [number, retry, audience, referralId]);

  // Keep keyboard navigation in the visible dialog. The parent handles Escape
  // before its own modal, so one press closes only History.
  function trapFocus(event) {
    if (event.key !== "Tab") return;
    const nodes = Array.from(dialog.current?.querySelectorAll("button:not(:disabled), [tabindex='0']") || []);
    if (!nodes.length) return;
    if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1).focus(); }
    else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0].focus(); }
  }
  const events = historyEvents(payload);
  return createPortal(
    <div className={styles.overlay} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialog} className={styles.dialog} role="dialog" aria-modal="true" aria-label={`Order history ${label}`} onKeyDown={trapFocus}>
        <span className={styles.headerIcon} aria-hidden="true"><HistoryIcon/></span>
        <div className={styles.body}>
          <div className={styles.header}>
            <div className={styles.headerText}><h2>Order History</h2><p>{label}</p></div>
            <button type="button" ref={close} className={styles.close} onClick={onClose} aria-label="Close history"><ClassicOrderIcon name="x"/></button>
          </div>
          {!payload && !error ? <div className={styles.message} role="status"><span className={styles.spinner}/>Loading history…</div> : null}
          {error ? <div className={styles.message} role="alert"><span>{error}</span><button type="button" onClick={() => setRetry(value => value + 1)}>Retry</button></div> : null}
          {payload && !events.length ? <div className={styles.message}>No recorded actions for this order.</div> : null}
          {events.length ? <>
            <div className={styles.scroll} tabIndex={0} aria-label="Timeline from oldest to newest">
              <ol className={styles.track}>
                {events.map((event, i) => <li key={event.id} className={styles.event} data-side={i % 2 ? "bottom" : "top"} data-latest={i === events.length - 1}><EventCard event={event}/></li>)}
              </ol>
            </div>
          </> : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}
