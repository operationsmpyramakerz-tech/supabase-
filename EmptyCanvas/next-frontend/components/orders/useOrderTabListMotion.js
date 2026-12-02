"use client";

import { useLayoutEffect, useRef } from "react";
import styles from "./OrderTabListMotion.module.css";

// Match Operations Orders: only the keyed list moves, never its surrounding
// workspace, details sheet, or tab bar. Data fetching remains independent.
export default function useOrderTabListMotion(tab, tabs) {
  const ref = useRef(null);
  const previousTabRef = useRef(tab);
  useLayoutEffect(() => {
    const previousTab = previousTabRef.current;
    previousTabRef.current = tab;
    const panel = ref.current;
    if (!panel || previousTab === tab) return;
    const previousIndex = tabs.findIndex(item => item.key === previousTab);
    const nextIndex = tabs.findIndex(item => item.key === tab);
    if (previousIndex < 0 || nextIndex < 0) return;
    panel.dataset.orderTabMotion = nextIndex > previousIndex ? "forward" : "backward";
  }, [tab, tabs]);
  return { ref, className: styles.list };
}
