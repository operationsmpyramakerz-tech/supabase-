"use client";

import ClassicOrderIcon from "./ClassicOrderIcon";
import { ORDER_PROGRESS_STEPS } from "../../lib/order-fulfillment-progress.mjs";

export default function OrderProgressTrack({ stage, loading = false }) {
  const current = loading ? 0 : Math.min(4, Math.max(1, Number(stage) || 1));
  return (
    <div className={`co-track-pill${loading ? " orders-detail-loading-track" : ""}`}
      role={loading ? undefined : "img"}
      aria-hidden={loading || undefined}
      aria-label={loading ? undefined : `Order progress: ${ORDER_PROGRESS_STEPS[current - 1].label}`}>
      {ORDER_PROGRESS_STEPS.map(({ icon, label }, index) => {
        const step = index + 1;
        return <span className={loading ? "orders-detail-loading-track-part" : "next-classic-track-fragment"} key={icon}>
          <span className={`co-track-step ${step <= current ? "is-active" : ""} ${step === current ? "is-current" : ""}`} title={label}><ClassicOrderIcon name={icon}/></span>
          {step < ORDER_PROGRESS_STEPS.length ? <span className={`co-track-conn ${step < current ? "is-active" : ""}`}/> : null}
        </span>;
      })}
    </div>
  );
}
