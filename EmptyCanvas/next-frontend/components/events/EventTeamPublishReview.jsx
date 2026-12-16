"use client";

import { useEffect, useRef, useState } from "react";
import { STAFFING_ROLES } from "../../lib/event-staffing.mjs";
import { inviteDate, inviteTime } from "../../lib/event-staffing-invite.mjs";
import EventIcon from "./EventIcon";

const roleLabels = new Map(STAFFING_ROLES.map(role => [role.id, role.label]));

async function publicationRequest(endpoint, day, action, payload = {}, signal) {
  const res = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ day, action, payload }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || "Could not load or publish the openings.");
  return data;
}

export default function EventTeamPublishReview({ endpoint, day, eventName, onClose, onPublished }) {
  const dialog = useRef(null);
  const publishPending = useRef(false);
  const [version, reload] = useState(0);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [publishing, setPublishing] = useState(false);
  const slots = preview?.slots || [];
  const spots = slots.reduce((total, slot) => total + slot.remaining, 0);
  const location = [preview?.venue, preview?.governorate].filter(Boolean).join(" · ");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    publicationRequest(endpoint, day, "portal-preview", {}, controller.signal).then(data => {
      if (!controller.signal.aborted) setPreview(data.preview);
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message || "Could not load the preview.");
    });
    return () => controller.abort();
  }, [endpoint, day, version]);

  function retry() {
    setError(""); setPreview(null); reload(value => value + 1);
  }
  function close() {
    if (!publishPending.current) onClose(Boolean(preview?.published));
  }
  async function publish() {
    if (!preview?.revision || preview.published || !slots.length || publishPending.current || error) return;
    publishPending.current = true;
    setPublishing(true); setError("");
    try {
      const result = await publicationRequest(endpoint, day, "portal-publish", { revision: preview.revision });
      onPublished(result.alreadyPublished === true);
    } catch (err) {
      setPreview(null);
      setError(err.message || "Publication could not be confirmed. Refresh before trying again.");
    } finally {
      publishPending.current = false;
      setPublishing(false);
    }
  }

  return <dialog ref={dialog} className="event-staffing-invite-dialog event-publication-review" aria-labelledby="event-publication-title"
    onCancel={e => { e.preventDefault(); close(); }}>
    <header className="event-publication-review__header">
      <span className="event-publication-review__icon" aria-hidden="true"><EventIcon name="calendar" /></span>
      <div><h3 id="event-publication-title">Review before publishing</h3><p>{preview?.eventName || eventName} · {inviteDate(day)}</p>
        {location && <p>{location}</p>}</div>
    </header>
    <div className="event-publication-review__body">
      {!preview && !error && <p role="status">Checking available openings…</p>}
      {error && <div className="event-staffing-error" role="alert">{error} <button type="button" onClick={retry}>Refresh preview</button></div>}
      {preview?.published && <p role="status">This day is already published. You can stop taking requests from Staffing.</p>}
      {preview && !preview.published && (slots.length ? <>
        <p>These are the future shifts with open spots for signed-in Event Team members. Times are in Cairo.</p>
        <div className="event-publication-review__total"><strong>{slots.length} {slots.length === 1 ? "shift opening" : "shift openings"}</strong><span>{spots} {spots === 1 ? "spot" : "spots"} open</span></div>
        <ul aria-label="Open shifts">
          {slots.map(slot => <li key={JSON.stringify([slot.station, slot.role, slot.start, slot.end])}>
            <div><strong>{slot.station || "General Team"}</strong><p>{roleLabels.get(slot.role) || slot.role} · {inviteTime(slot.start)}–{inviteTime(slot.end)}</p></div>
            <span>{slot.remaining} open</span>
          </li>)}
        </ul>
      </> : <p>No future shifts with open spots for this day. Add a staffing target or choose a different day.</p>)}
    </div>
    <footer className="event-staffing-shift-actions">
      <button type="button" onClick={close} disabled={publishing}>{preview?.published ? "Close" : "Cancel"}</button>
      {!preview?.published && <button type="button" className="event-staffing-primary" disabled={publishing || !slots.length || Boolean(error)} onClick={publish}>
        {publishing ? "Publishing…" : "Confirm publish"}
      </button>}
    </footer>
  </dialog>;
}
