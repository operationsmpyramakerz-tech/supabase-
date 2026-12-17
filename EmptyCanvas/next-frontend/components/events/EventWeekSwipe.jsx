"use client";

import { useLayoutEffect, useRef, useState } from "react";

const motionMs = 245;

export default function EventWeekSwipe({ weekKey, previous, children, next, onShift }) {
  const gesture = useRef(null);
  const skipClick = useRef(false);
  const timer = useRef(null);
  const [motion, setMotion] = useState({ x: 0, settling: false });

  useLayoutEffect(() => {
    gesture.current = null;
    setMotion({ x: 0, settling: false });
    return () => {
      window.clearTimeout(timer.current);
      timer.current = null;
    };
  }, [weekKey]);

  function begin(event) {
    if (!event.isPrimary || event.button !== 0 || timer.current != null) return;
    skipClick.current = false;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, started: event.timeStamp, axis: null };
  }

  function move(event) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId || current.axis === "vertical") return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      current.axis = Math.abs(dx) > Math.abs(dy) * 1.15 ? "horizontal" : "vertical";
      if (current.axis === "vertical") return;
      skipClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const width = event.currentTarget.clientWidth;
    const allowed = dx > 0 ? previous : next;
    setMotion({ x: Math.max(-width, Math.min(width, dx * (allowed ? 1 : 0.25))), settling: false });
  }

  function settle(direction, width) {
    if (timer.current != null) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setMotion({ x: 0, settling: false });
      if (direction) onShift(direction);
      return;
    }
    setMotion({ x: -direction * width, settling: true });
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setMotion({ x: 0, settling: false });
      if (direction) onShift(direction);
    }, motionMs);
  }

  function finish(event, cancelled = false) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null;
    if (current.axis !== "horizontal") return;
    const dx = event.clientX - current.x;
    const width = event.currentTarget.clientWidth;
    const pixels = Math.abs(dx);
    const quick = pixels >= 28 && pixels / Math.max(1, event.timeStamp - current.started) >= 0.48;
    const travel = !cancelled && width > 0 && (pixels >= Math.max(40, width * 0.2) || quick);
    const direction = travel ? (dx < 0 && next ? 1 : dx > 0 && previous ? -1 : 0) : 0;
    settle(direction, width);
  }

  return <div className="event-week-swipe" tabIndex={0}
    role="group" aria-label="Week dates. Swipe or use left and right arrow keys to change week."
    onPointerDown={begin} onPointerMove={move}
    onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}
    onLostPointerCapture={event => {
      // The original tile loses implicit touch capture when the strip takes over.
      if (event.target === event.currentTarget) finish(event, true);
    }}
    onPointerLeave={event => {
      if (gesture.current?.id === event.pointerId && !event.currentTarget.hasPointerCapture(event.pointerId)) gesture.current = null;
    }}
    onClickCapture={event => {
      if (event.detail !== 0 && skipClick.current) {
        skipClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }
    }}
    onKeyDown={event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      if (direction < 0 ? previous : next) settle(direction, event.currentTarget.clientWidth);
    }}>
    <div className="event-week-access-nav">
      {previous && <button type="button" onClick={event => settle(-1, event.currentTarget.closest(".event-week-swipe").clientWidth)}>Previous week</button>}
      {next && <button type="button" onClick={event => settle(1, event.currentTarget.closest(".event-week-swipe").clientWidth)}>Next week</button>}
    </div>
    <div className="event-week-track" data-settling={motion.settling}
      style={{ "--week-offset": `${motion.x}px`, "--week-duration": `${motionMs}ms` }}>
      <div className="event-week-panel" aria-hidden="true" inert>{previous}</div>
      <div className="event-week-panel">{children}</div>
      <div className="event-week-panel" aria-hidden="true" inert>{next}</div>
    </div>
  </div>;
}
