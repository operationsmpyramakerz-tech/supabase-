"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderPriorityBadge from "./OrderPriorityBadge";
import { orderCreatedDate, orderDeliveryDate, orderPriority } from "./order-summary-meta.mjs";
import layout from "./OperationsOrderLayout.module.css";

const TYPES = {
  requestproducts: { label: "Request Products", icon: "shopping-cart", accent: "#22c55e", accentDark: "#15803d" },
  withdrawproducts: { label: "Withdraw Products", icon: "log-out", accent: "#ef4444", accentDark: "#b91c1c" },
  requestmaintenance: { label: "Request Maintenance", icon: "tool", accent: "#f2b705", accentDark: "#a16207" },
};

function Skeleton({ width = "100%", height = 12, round = false }) {
  return <span className={`orders-detail-loading-skeleton ${round ? "orders-detail-loading-pill" : ""}`} style={{ width, height }} aria-hidden="true" />;
}

function formatDate(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(parsed);
}

function LoadingContent({ group }) {
  const stage = Math.min(4, Math.max(1, Number(group.stage) || 1));
  const count = Math.min(6, Math.max(1, group.orderIds?.length || group.items?.length || 3));
  return (
    <div className="co-modal-scroll-region">
      {/* These are visual placeholders, not enabled actions or permission grants. */}
      <div className={layout.toolbar} aria-hidden="true">
        <Skeleton width={40} height={40} round />
        <div style={{ marginLeft: "auto", display: "flex", gap: 9 }}>
          {[0, 1, 2].map(key => <Skeleton key={key} width={40} height={40} round />)}
        </div>
      </div>
      <div className="next-operations-order-modal-summary orders-detail-loading-summary">
        <div><span>Created Date</span>{formatDate(orderCreatedDate(group)) ? <strong>{formatDate(orderCreatedDate(group))}</strong> : <Skeleton width="64%" />}</div>
        <div><span>Delivery Date</span>{formatDate(orderDeliveryDate(group)) ? <strong>{formatDate(orderDeliveryDate(group))}</strong> : <Skeleton width="64%" />}</div>
        <div><span>Components</span><Skeleton width="36%" /></div>
        <div><span>Priority</span><OrderPriorityBadge value={orderPriority(group)} /></div>
      </div>
      <div className="co-track-pill orders-detail-loading-track" aria-hidden="true">
        {["eye", "activity", "truck", "home"].map((icon, index) => (
          <span className="orders-detail-loading-track-part" key={icon}>
            <span className={`co-track-step ${index < stage ? "is-active" : ""} ${index + 1 === stage ? "is-current" : ""}`}><ClassicOrderIcon name={icon} /></span>
            {index < 3 ? <span className={`co-track-conn ${index + 1 < stage ? "is-active" : ""}`} /> : null}
          </span>
        ))}
      </div>
      <div className="co-modal-body">
        <div className={layout.reason}><span>Reason</span><Skeleton width="58%" /></div>
        <div className={layout.componentsFrame} aria-hidden="true">
          {Array.from({ length: count }, (_, index) => (
            <div className="co-item next-operations-order-item orders-detail-loading-product" key={index}>
              <div className="orders-detail-loading-product-details"><Skeleton width={index % 2 ? "74%" : "92%"} height={15} /><Skeleton width="63%" /></div>
              <div className="orders-detail-loading-product-meta"><Skeleton width={30} height={10} /><Skeleton width={30} height={21} /></div>
            </div>
          ))}
        </div>
        <span className="orders-detail-loading-status" role="status" aria-live="polite"><span className="orders-detail-loading-spinner" aria-hidden="true" /> Loading order details…</span>
      </div>
    </div>
  );
}

/**
 * One persistent overlay/dialog for a single open session. Its header,
 * backdrop, scroll lock and mobile viewport never remount when the lazy
 * Operations content becomes available.
 */
export default function OperationsOrderSheet({ group, loading, editing, onClose, dialogRef }) {
  const overlayRef = useRef(null);
  const typeKey = String(group.orderType || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const type = TYPES[typeKey] || { label: String(group.orderType || "Order"), icon: "package", accent: "#64748b", accentDark: "#334155" };

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return undefined;
    const viewport = window.visualViewport;
    const update = () => {
      const height = Math.min(window.innerHeight, viewport?.height ?? window.innerHeight);
      const offsetTop = Math.max(0, viewport?.offsetTop ?? 0);
      if (Number.isFinite(height) && height > 0) {
        overlay.style.setProperty("--operations-visible-height", `${Math.floor(height)}px`);
        overlay.style.setProperty("--operations-visible-top", `${Math.floor(offsetTop)}px`);
      }
    };
    document.body.classList.add("co-modal-open");
    update();
    window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      document.body.classList.remove("co-modal-open");
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, []);

  useEffect(() => {
    // The loaded content takes over Escape (nested History, menu, edit, etc.).
    if (!loading) return undefined;
    const close = event => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [loading, onClose]);

  return (
    <div ref={overlayRef} className={`co-modal-overlay is-open ${layout.operationsOverlay}`} aria-hidden="false" onMouseDown={event => { if (event.target === event.currentTarget && !editing) onClose(); }}>
      <div ref={dialogRef} className={`co-modal-dialog next-operations-order-modal ${layout.redesign}`} role="dialog" aria-modal="true" aria-labelledby="operations-order-title" aria-busy={loading ? true : undefined}>
        <span className="co-modal-type-badge" style={{ "--co-order-type-accent": type.accent, "--co-order-type-accent-dark": type.accentDark }} aria-hidden="true"><ClassicOrderIcon name={type.icon} /></span>
        <button type="button" className={layout.operationsClose} onClick={onClose} aria-label={loading ? "Cancel opening order" : "Close order details"}><ClassicOrderIcon name="x" /></button>
        <div className="co-modal-header"><div className="co-modal-head-left"><div className="co-modal-status" id="operations-order-title">{group.orderIdLabel || type.label}</div></div></div>
        {loading ? <LoadingContent group={group} /> : null}
      </div>
    </div>
  );
}
