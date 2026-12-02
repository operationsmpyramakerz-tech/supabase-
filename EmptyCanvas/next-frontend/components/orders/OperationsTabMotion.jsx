"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ClassicOrderIcon from "./ClassicOrderIcon";
import styles from "./OperationsTabMotion.module.css";

// A presentation-only wrapper for Operations Orders. The shared connected
// tabs keep their layout, semantics, keyboard navigation and change handler.
export default function OperationsTabMotion({ active, tabs, children }) {
  const scopeRef = useRef(null);
  const pillRef = useRef(null);
  const previousActiveRef = useRef(null);
  const [rail, setRail] = useState(null);
  const selected = tabs.find(item => item.key === active) || tabs[0];

  // Mount the persistent visual indicator inside the actual scrolling rail,
  // so it stays aligned even when a narrow screen scrolls the tabs.
  useLayoutEffect(() => {
    setRail(scopeRef.current?.querySelector('[role="tablist"]') || null);
  }, [active]);

  useLayoutEffect(() => {
    const pill = pillRef.current;
    const button = rail?.querySelector('[role="tab"][aria-selected="true"]');
    if (!rail || !pill || !button) return undefined;

    const moved = previousActiveRef.current !== null && previousActiveRef.current !== active;
    previousActiveRef.current = active;

    const syncGeometry = () => {
      const bounds = rail.getBoundingClientRect();
      const target = button.getBoundingClientRect();
      if (!target.width || !target.height) return;
      // Rail coordinates (not viewport coordinates) also work when scrolled.
      const px = value => `${Math.round(value * 100) / 100}px`;
      const geometry = {
        "--operations-pill-x": px(target.left - bounds.left),
        "--operations-pill-y": px(target.top - bounds.top),
        "--operations-pill-width": px(target.width),
        "--operations-pill-height": px(target.height),
      };
      for (const [name, value] of Object.entries(geometry)) {
        if (pill.style.getPropertyValue(name) !== value) pill.style.setProperty(name, value);
      }
      rail.dataset.operationsPillReady = "true";
    };

    // On first paint show the indicator at the actual selected tab without
    // animating from zero. Subsequent selections retarget the same CSS
    // transition, even if the user clicks again before it finishes.
    if (moved) rail.dataset.operationsPillMoved = "true";
    syncGeometry();

    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(syncGeometry) : null;
    observer?.observe(rail);
    observer?.observe(button);
    window.addEventListener("resize", syncGeometry);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncGeometry);
    };
  }, [rail, active]);

  return (
    <div className={styles.scope} ref={scopeRef}>
      {children}
      {rail && selected ? createPortal(
        <span ref={pillRef} className={styles.selectionPill} data-operations-active-pill aria-hidden="true">
          <span className={styles.pillContent} key={selected.key}>
            <span className={styles.icon}><ClassicOrderIcon name={selected.icon} /></span>
            <span className={styles.label}>{selected.label}</span>
          </span>
        </span>, rail
      ) : null}
    </div>
  );
}
