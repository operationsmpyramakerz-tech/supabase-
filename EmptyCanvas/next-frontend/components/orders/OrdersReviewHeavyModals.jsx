"use client";
import { OrderApprovalSignatureCards, useOrderApprovalSignatures } from "./OrderApprovalSignatures";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderSignPanel from "../approvals/OrderSignPanel";
import layout from "./ReviewOrderLayout.module.css";
import { reviewSignTarget } from "../../lib/orders-review-sign-policy.mjs";
import UnifiedOrderCreatorPopover from "./UnifiedOrderCreatorPopover";

import OrderPriorityBadge from "./OrderPriorityBadge";
import { orderCreatedDate, orderDeliveryDate, orderPriority } from "./order-summary-meta.mjs";
import { groupOrderItems, OrderSortButton } from "./OrderGrouping";
import ProgressiveOrderGroups from "./ProgressiveOrderGroups";
import OrderComponentSearch, { matchesOrderComponentSearch } from "./OrderComponentSearch";
import { MaintenanceComponentCards } from "./MaintenanceComponentCards";
import OrderHistoryTimeline, { HistoryIcon } from "./OrderHistoryTimeline";

const OrderDownloadModal = dynamic(() => import("./OrderDownloadModal"), { ssr: false });

const DIRECT_API_BASE = "/next/api";
const PASSWORD_ACTIONS = {
  archive: {
    title: "Archive order",
    description: "Enter admin password to move this order to Archive.",
    button: "Archive",
    endpoint: `${DIRECT_API_BASE}/sv-orders/mutations-direct`,
    directAction: "archive",
    icon: "archive",
    danger: true,
  },
  unarchive: {
    title: "UnArchive order",
    description: "Enter admin password to restore this order.",
    button: "UnArchive",
    endpoint: `${DIRECT_API_BASE}/sv-orders/mutations-direct`,
    directAction: "unarchive",
    icon: "rotate-ccw",
  },
  editReview: {
    title: "Edit review decision",
    description: "Enter admin password to update the approval status for each component.",
    button: "Continue",
    endpoint: `${DIRECT_API_BASE}/sv-orders/mutations-direct`,
    directAction: "verify-edit",
    icon: "edit-2",
  },
};

const APPROVAL_COLORS = {
  "not-started": { bg: "#FEF3C7", fg: "#92400E", bd: "#FDE68A" },
  approved: { bg: "#D1FAE5", fg: "#065F46", bd: "#A7F3D0" },
  rejected: { bg: "#FEE2E2", fg: "#B91C1C", bd: "#FECACA" },
  archive: { bg: "#F3E8FF", fg: "#6B21A8", bd: "#E9D5FF" },
};

function text(value) { return String(value ?? "").trim(); }
function lower(value) { return text(value).toLowerCase(); }
function finite(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
function dateValue(value) {
  const date = new Date(value || 0);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}
function formatDate(value) {
  const date = dateValue(value);
  if (!date.getTime()) return "—";
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(date);
}
function formatMoney(value) {
  return new Intl.NumberFormat("en-EG", { style: "currency", currency: "EGP", maximumFractionDigits: 2 }).format(finite(value));
}
function formatQuantity(value) {
  const number = finite(value);
  return Number.isInteger(number) ? String(number) : String(Math.round(number * 1000) / 1000);
}
function normalizeApproval(value) {
  const key = lower(value).replace(/[_.-]+/g, " ").replace(/\s+/g, " ").trim();
  if (key.includes("approv")) return "Approved";
  if (key.includes("reject")) return "Rejected";
  return "Not Started";
}
function approvalKey(value) {
  const normalized = normalizeApproval(value);
  if (normalized === "Approved") return "approved";
  if (normalized === "Rejected") return "rejected";
  return "not-started";
}
function isArchived(item) { return /archive/.test(lower(item?.status)); }
function effectiveQuantity(item) {
  const edited = item?.quantityEdited ?? item?.quantity_edited_by_supervisor;
  if (edited !== null && edited !== undefined && edited !== "") return finite(edited);
  return finite(item?.quantityRequested ?? item?.quantity);
}
function itemTotal(item) { return Math.abs(effectiveQuantity(item)) * Math.abs(finite(item?.unitPrice ?? item?.unit_price)); }
function orderTypeKey(value) { return lower(value).replace(/[^a-z0-9]/g, ""); }
function notionColorVars(value) {
  const map = {
    default: { bg: "#E5E7EB", fg: "#374151", bd: "#D1D5DB" }, gray: { bg: "#E5E7EB", fg: "#374151", bd: "#D1D5DB" },
    brown: { bg: "#F3E8E2", fg: "#6B4F3A", bd: "#E7D3C8" }, orange: { bg: "#FFEDD5", fg: "#9A3412", bd: "#FED7AA" },
    yellow: { bg: "#FEF3C7", fg: "#92400E", bd: "#FDE68A" }, green: { bg: "#D1FAE5", fg: "#065F46", bd: "#A7F3D0" },
    blue: { bg: "#DBEAFE", fg: "#1D4ED8", bd: "#BFDBFE" }, purple: { bg: "#EDE9FE", fg: "#6D28D9", bd: "#DDD6FE" },
    pink: { bg: "#FCE7F3", fg: "#BE185D", bd: "#FBCFE8" }, red: { bg: "#FEE2E2", fg: "#B91C1C", bd: "#FECACA" },
  };
  const key = lower(value).replace(/_background$/i, "") || "default";
  return map[key] || map.default;
}
function orderTypeMeta(value, color) {
  const key = orderTypeKey(value);
  if (key === "requestproducts") return { label: "Request Products", icon: "shopping-cart", bg: "#DCFCE7", fg: "#166534", bd: "#86EFAC", accent: "#22c55e", accentDark: "#15803d" };
  if (key === "withdrawproducts") return { label: "Withdraw Products", icon: "log-out", bg: "#FEE2E2", fg: "#B91C1C", bd: "#FECACA", accent: "#ef4444", accentDark: "#b91c1c" };
  if (key === "requestmaintenance") return { label: "Request Maintenance", icon: "tool", bg: "#FEF3C7", fg: "#92400E", bd: "#FDE68A", accent: "#f2b705", accentDark: "#a16207" };
  const fallback = notionColorVars(color);
  return { label: text(value) || "Order", icon: "package", ...fallback, accent: "#64748b", accentDark: "#334155" };
}
function orderTypeHeaderTitle(value, color, fallback = "Order") {
  const key = orderTypeKey(value);
  if (key === "requestproducts") return "Request";
  if (key === "withdrawproducts") return "Withdrawal";
  if (key === "requestmaintenance") return "Maintenance";
  const label = orderTypeMeta(value, color).label;
  return label && label !== "Order" ? label : fallback;
}
function isMaintenanceOrder(value) { return orderTypeKey(value) === "requestmaintenance"; }
function statusIndex(value) {
  const status = lower(value).replace(/[_-]+/g, " ");
  if (/(archive|archived)/.test(status)) return 5;
  if (/(arrived|delivered|received)/.test(status)) return 4;
  if (/(shipped|shipping|on the way|delivering|prepared)/.test(status)) return 3;
  if (/(in progress|inprogress|progress)/.test(status)) return 2;
  return 1;
}

function statusLabel(value) {
  if (value === "approved") return "Approved";
  if (value === "rejected") return "Rejected";
  if (value === "mixed") return "Mixed review";
  if (value === "archive") return "Archive";
  return "Not Started";
}
function workflowProgress(group) {
  return Math.max(1, ...group.items.map((item) => Math.min(4, statusIndex(item?.status))));
}

function MixedStatusPill() {
  return <span className="co-status-btn sv-mixed-approval-pill" aria-label="Approved and Rejected"><span className="sv-mixed-approval-pill__part sv-mixed-approval-pill__part--approved">Approved</span><span className="sv-mixed-approval-pill__part sv-mixed-approval-pill__part--rejected">Rejected</span></span>;
}
function ApprovalPill({ approval, className = "co-status-btn", reason = "", onReason = null }) {
  const key = approval === "archive" ? "archive" : approvalKey(approval);
  const vars = APPROVAL_COLORS[key] || APPROVAL_COLORS["not-started"];
  const style = { "--tag-bg": vars.bg, "--tag-fg": vars.fg, "--tag-border": vars.bd };
  if (key === "rejected" && reason && onReason) return <button type="button" className={`${className} sv-rejected-reason-trigger`} style={style} onClick={(event) => { event.preventDefault(); event.stopPropagation(); onReason(reason); }}>{statusLabel(key)}</button>;
  return <span className={className} style={style}>{statusLabel(key)}</span>;
}

function ProgressTrack({ value }) {
  const icons = ["eye", "activity", "truck", "home"];
  const safe = Math.min(4, Math.max(1, Number(value) || 1));
  return <div className="co-track-pill" role="img" aria-label="Order progress">{icons.map((icon, index) => {
    const step = index + 1;
    return <span className="next-classic-track-fragment" key={icon}><span className={`co-track-step ${step <= safe ? "is-active" : ""} ${step === safe ? "is-current" : ""}`}><ClassicOrderIcon name={icon} /></span>{step < 4 ? <span className={`co-track-conn ${step < safe ? "is-active" : ""}`} /> : null}</span>;
  })}</div>;
}

function QuantityEditor({ item, busy, onSave, onCancel }) {
  const [value, setValue] = useState(formatQuantity(effectiveQuantity(item)));
  useEffect(() => setValue(formatQuantity(effectiveQuantity(item))), [item?.id, item?.quantityEdited, item?.quantity]);
  return <form className="next-classic-qty-editor" onSubmit={async (event) => { event.preventDefault(); try { if (await onSave(item, value) === true) onCancel(); } catch { /* Keep the editor open when saving fails. */ } }}>
    <input className="sv-qty-input" type="number" step="any" value={value} onChange={(event) => setValue(event.target.value)} disabled={busy} aria-label={`Quantity for ${text(item?.productName) || "component"}`} />
    <div className="sv-qty-actions"><button type="button" className="sv-qty-btn" onClick={onCancel}>×</button><button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy || !text(value)}>Save</button></div>
  </form>;
}

function ReviewDetailsLoadState({ group, loading, error, onRetry, onClose }) {
  useEffect(() => {
    if (!group) return undefined;
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    document.body.classList.add("co-modal-open");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("co-modal-open");
    };
  }, [group, onClose]);
  const typeMeta = orderTypeMeta(group.orderType, group.orderTypeColor);
  return <div className="co-modal-overlay is-open" aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="co-modal-dialog next-review-order-modal" role="dialog" aria-modal="true" aria-label={`${group.orderIdLabel} review details`}>
      <span className="co-modal-type-badge" style={{ "--co-order-type-accent": typeMeta.accent, "--co-order-type-accent-dark": typeMeta.accentDark }} aria-hidden="true"><ClassicOrderIcon name={typeMeta.icon} /></span>
      <button type="button" className="co-modal-close" onClick={onClose} aria-label="Close order details" />
      <div className="co-modal-header"><div className="co-modal-head-left"><div className="co-modal-status">{isMaintenanceOrder(group.orderType) ? "Order review" : group.orderIdLabel}</div></div></div>
      <div className="co-modal-scroll-region">
      <div className="next-review-order-modal-summary" aria-label="Review order summary">
        <div><span>Created Date</span><strong>{formatDate(orderCreatedDate(group))}</strong></div>
        <div><span>Delivery Date</span><strong>{formatDate(orderDeliveryDate(group))}</strong></div>
        <div><span>Components</span><strong>{group.items.length}</strong></div>
        <div><span>Priority</span><OrderPriorityBadge value={orderPriority(group)} /></div>
      </div>
      <div className="co-modal-body">
        <div className={`creator-profile-state ${error ? "creator-profile-state--error" : ""}`}>
          <span>{error || (loading ? "Loading order details..." : "Preparing order details...")}</span>
          {error ? <button type="button" className="ro-action-btn ro-action-btn--dark" onClick={onRetry}>Try again</button> : null}
        </div>
      </div>
      </div>
    </div>
  </div>;
}

function ReviewDetailsModal({ group, activeTab, busyIds, onClose, onQuantitySave, onDecision, onBulkDecision, onPasswordAction, onReason, onExport, onSignedChange, permissions = {} }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [legacyKey, setLegacyKey] = useState("");
  const [editingQty, setEditingQty] = useState("");
  const [sortMode, setSortMode] = useState("no-tag");
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const canHistory = permissions.history === true;
  const historyNumber = /^ORD-([1-9]\d{0,9})$/i.exec(text(group?.orderIdLabel))?.[1];
  const [componentSearch, setComponentSearch] = useState("");
  const moreRef = useRef(null);
  const overlayRef = useRef(null);

  // The Android browser/PWA can resize its visible viewport independently of
  // the layout viewport. Keep only the redesigned review sheet inside it.
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return undefined;
    const viewport = window.visualViewport;
    const update = () => {
      const height = Math.min(window.innerHeight, viewport?.height ?? window.innerHeight);
      const offsetTop = Math.max(0, viewport?.offsetTop ?? 0);
      if (Number.isFinite(height) && height > 0) {
        overlay.style.setProperty("--review-visible-height", `${Math.floor(height)}px`);
        overlay.style.setProperty("--review-visible-top", `${Math.floor(offsetTop)}px`);
      }
    };
    update();
    window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [group?.key, group?.orderType]);

  useEffect(() => {
    if (!group) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      if (historyOpen && canHistory) { setHistoryOpen(false); return; }
      if (downloadOpen) {
        event.preventDefault();
        setDownloadOpen(false);
        return;
      }
      if (moreOpen) {
        event.preventDefault();
        setMoreOpen(false);
        return;
      }
      onClose();
    };
    const onPointerDown = (event) => {
      if (moreOpen && !moreRef.current?.contains(event.target)) setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.body.classList.add("co-modal-open");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.body.classList.remove("co-modal-open");
    };
  }, [group, moreOpen, downloadOpen, historyOpen, canHistory, onClose]);

  useEffect(() => { setMoreOpen(false); setEditingQty(""); setDownloadOpen(false); setHistoryOpen(false); setSortMode("no-tag"); setComponentSearch(""); }, [group?.key, activeTab]);
  const signRevisionKey = JSON.stringify((group?.items || []).map(item=>[item.id,item.quantityEdited,item.quantityRequested,item.reason,item.issueDescription]));
  const approvalSignatures = useOrderApprovalSignatures({ scope: "review", orderLabel: group?.orderIdLabel,
    orderIds: group?.orderIds || group?.items?.map(item => item.id),
    enabled: !group?.archived && group?.approval === "approved", refreshKey: signRevisionKey });
  if (!group) return null;

  const archived = group.archived;
  const approval = group.approval;
  const signTarget = reviewSignTarget(group.orderType,group.orderIdLabel);
  const signKey = group.key + ":" + signRevisionKey;
  const legacy = !signTarget || legacyKey === signKey;
  const canAct = !archived && approval === "not-started" && activeTab === "not-started";
  const showEdit = legacy && permissions.update_approval && !archived && (approval === "approved" || approval === "rejected" || activeTab === "approved" || activeTab === "rejected");
  const showArchive = permissions.archive && !archived && ["not-started", "approved", "rejected"].includes(activeTab);
  const showUnarchive = permissions.unarchive && (archived || activeTab === "archive");
  const maintenance = isMaintenanceOrder(group.orderType);
  const redesigned = !maintenance;
  const headerTitle = redesigned ? group.orderIdLabel : orderTypeHeaderTitle(group.orderType, group.orderTypeColor, statusLabel(approval));
  // The order total is independent of filtering, sorting and progressive row rendering.
  const grandTotal = group.items.reduce((sum, item) => sum + itemTotal(item), 0);
  const typeMeta = orderTypeMeta(group.orderType, group.orderTypeColor);
  const groupedItems = useMemo(() => {
    const matches = componentSearch.trim()
      ? group.items.filter((item) => matchesOrderComponentSearch(item, componentSearch))
      : group.items;
    return groupOrderItems(matches, sortMode);
  }, [group.key, group.items, componentSearch, sortMode]);
  const state = archived ? "archive" : approval;

  const menuAction = (action) => {
    setMoreOpen(false);
    onPasswordAction(action, group);
  };

  const renderItem = (item, index) => {
    const itemApproval = approvalKey(item?.approval ?? item?.svApproval ?? item?.sv_approval);
    const itemBusy = busyIds.has(text(item?.id));
    const itemReason = text(item?.rejectedReason ?? item?.rejected_reason);
    const qtyRequested = finite(item?.quantityRequested ?? item?.quantity_requested ?? item?.quantity);
    const qtyEdited = item?.quantityEdited ?? item?.quantity_edited_by_supervisor ?? item?.quantityEditedBySupervisor;
    const showEdited = qtyEdited !== null && qtyEdited !== undefined && qtyEdited !== "" && finite(qtyEdited) !== qtyRequested;
    const safeUrl = text(item?.productUrl ?? item?.product_url);
    const itemControls = canAct && !maintenance && (permissions.quantity || (legacy && permissions.approve));
    const editing = editingQty === text(item?.id);
    // The order-level Approved & Signed card already conveys approval.
    // Keep other row states and existing legacy/maintenance behavior.
    const showItemStatus = !maintenance && (!redesigned || (itemApproval !== "approved" && (legacy || itemApproval !== "not-started")));
    const quantity = showEdited ? <span className="sv-qty-diff"><span className="sv-qty-old">{formatQuantity(qtyRequested)}</span><strong className="sv-qty-new">{formatQuantity(qtyEdited)}</strong></span> : <strong>{formatQuantity(qtyRequested)}</strong>;
    return <div className="co-item next-review-order-item" key={text(item?.id) || index}>
      <div className="co-item-left"><div className="co-item-title"><div className="co-item-name">{text(item?.productName) || "Unknown Product"}</div>{/^https?:\/\//i.test(safeUrl) ? <a className="co-item-link" href={safeUrl} target="_blank" rel="noopener noreferrer" title="Open component link" aria-label="Open component link" onClick={(event) => event.stopPropagation()}><ClassicOrderIcon name="external-link" /></a> : null}</div>{!maintenance ? <div className="co-item-sub">Unit: {formatMoney(item?.unitPrice ?? item?.unit_price)} · Total: {formatMoney(itemTotal(item))}</div> : null}</div>
      {redesigned ? <div className={layout.quantity}><span>QTY</span>{quantity}</div> : null}
      {(!redesigned || showItemStatus || itemControls || editing) ? <div className="co-item-right">
        {!redesigned && !maintenance ? <div className="co-item-total">Qty: {quantity}</div> : null}
        {showItemStatus ? <ApprovalPill approval={itemApproval} className="co-item-status" reason={itemReason} onReason={onReason} /> : null}
        {itemControls ? <div className="next-review-item-actions">{permissions.quantity ? <button className="next-review-action-btn next-review-action-btn--edit" type="button" disabled={itemBusy} onClick={() => setEditingQty((current) => current === text(item?.id) ? "" : text(item?.id))}><ClassicOrderIcon name="edit-2" /><span>Edit qty</span></button> : null}{legacy && permissions.approve ? <button className="next-review-action-btn next-review-action-btn--reject" type="button" disabled={itemBusy} onClick={() => onDecision(item, "Rejected")}><ClassicOrderIcon name="x" /><span>Reject</span></button> : null}{legacy && permissions.approve ? <button className="next-review-action-btn next-review-action-btn--approve" type="button" disabled={itemBusy} onClick={() => onDecision(item, "Approved")}><ClassicOrderIcon name="check" /><span>Approve</span></button> : null}</div> : null}
        {editing ? <QuantityEditor item={item} busy={itemBusy} onSave={onQuantitySave} onCancel={() => setEditingQty("")} /> : null}
      </div> : null}
    </div>;
  };

  const toolbar = <div className={redesigned ? layout.toolbar : "co-modal-actions ro-actions ro-actions--right order-group-sort-actions order-modal-search-actions order-detail-toolkit"}>
          <OrderComponentSearch key={`${group.key}:${activeTab}`} value={componentSearch} onChange={setComponentSearch} collapseOnToggle={redesigned} />
          <button type="button" className="ro-action-btn ro-action-btn--light" aria-label="Download" title="Download" onClick={() => setDownloadOpen(true)}><ClassicOrderIcon name="download" />{!redesigned && <span>Download</span>}</button>
          {canHistory && historyNumber ? <button type="button" className="ro-action-btn ro-action-btn--light" aria-label="Order history" title="History" aria-haspopup="dialog" onClick={() => setHistoryOpen(true)}><HistoryIcon /></button> : null}
          {!maintenance ? <OrderSortButton value={sortMode} onChange={setSortMode} allowNoTag /> : null}
        </div>;
  const approvalPanel = signTarget ? <OrderSignPanel key={group.key} target={signTarget} revisionKey={signRevisionKey} onLegacy={enabled=>setLegacyKey(enabled?signKey:"")} onChange={onSignedChange} compactFooter={redesigned} hideApprovedSummary={approvalSignatures.length > 0}/> : null;

  return <div ref={redesigned ? overlayRef : undefined} className={`co-modal-overlay is-open${redesigned ? " " + layout.reviewOverlay : ""}`} aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={`co-modal-dialog next-review-order-modal${maintenance ? " next-maintenance-review-modal" : ""}${redesigned ? " " + layout.redesign : ""}`} role="dialog" aria-modal={historyOpen && canHistory ? undefined : true} aria-hidden={historyOpen && canHistory ? true : undefined} aria-label={`${group.orderIdLabel} review details`}>
      <span className="co-modal-type-badge" style={{ "--co-order-type-accent": typeMeta.accent, "--co-order-type-accent-dark": typeMeta.accentDark }} aria-hidden="true"><ClassicOrderIcon name={typeMeta.icon} /></span>
      {(showEdit || showArchive || showUnarchive) ? <div className="co-modal-more" ref={moreRef}>
        <button type="button" className="co-modal-more-btn" aria-label="Order review actions" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen((stateValue) => !stateValue)}><span className="co-modal-more-dots">⋮</span></button>
        {moreOpen ? <div className="co-modal-more-panel" role="menu" aria-label="Order review actions">
          {showEdit ? <button type="button" className="co-modal-more-item" onClick={() => menuAction("editReview")}><ClassicOrderIcon name="edit-2" /><span>Edit review</span></button> : null}
          {showArchive ? <button type="button" className="co-modal-more-item" onClick={() => menuAction("archive")}><ClassicOrderIcon name="archive" /><span>Archive</span></button> : null}
          {showUnarchive ? <button type="button" className="co-modal-more-item" onClick={() => menuAction("unarchive")}><ClassicOrderIcon name="rotate-ccw" /><span>UnArchive</span></button> : null}
        </div> : null}
      </div> : null}
      <button type="button" className={redesigned ? layout.reviewClose : "co-modal-close"} onClick={onClose} aria-label="Close order details">{redesigned ? <ClassicOrderIcon name="x" /> : null}</button>
      <div className="co-modal-header"><div className="co-modal-head-left"><div className="co-modal-status">{headerTitle}</div></div></div>

      <div className="co-modal-scroll-region">
      {redesigned ? toolbar : null}
      <div className="next-review-order-modal-summary" aria-label="Review order summary">
        <div><span>Created Date</span><strong>{formatDate(orderCreatedDate(group))}</strong></div>
        <div><span>Delivery Date</span><strong>{formatDate(orderDeliveryDate(group))}</strong></div>
        <div><span>Components</span><strong>{group.items.length}</strong></div>
        <div><span>Priority</span><OrderPriorityBadge value={orderPriority(group)} /></div>
      </div>

      <ProgressTrack value={archived ? 4 : workflowProgress(group)} />
      <div className="co-modal-body">
        {!redesigned ? toolbar : null}
        {!maintenance ? <div className="co-modal-meta co-modal-meta--after-actions">
          <div className={layout.reason} dir="ltr"><span>Reason</span><strong dir="auto">{group.reason}</strong></div>
        </div> : null}
        {!redesigned ? approvalPanel : null}
        {canAct && permissions.bulk_approve && legacy ? <div className="next-review-bulk-actions"><div><span>Review all components</span><strong>{componentSearch.trim() ? `Applies to ALL ${group.items.length} components, including hidden search results.` : "Apply one decision to every item in this order."}</strong></div><div className="next-classic-review-actions"><button className="btn btn-success btn-xs" type="button" disabled={group.items.some((item) => busyIds.has(text(item?.id)))} onClick={() => onBulkDecision(group, "Approved")}><ClassicOrderIcon name="check" /> Approve all</button><button className="btn btn-danger btn-xs" type="button" disabled={group.items.some((item) => busyIds.has(text(item?.id)))} onClick={() => onBulkDecision(group, "Rejected")}><ClassicOrderIcon name="x" /> Reject all</button></div></div> : null}
        {maintenance ? <div className="next-maintenance-parity next-maintenance-details-embed">
          <MaintenanceComponentCards items={group.items} query={componentSearch} onClearSearch={() => setComponentSearch("")} />
        </div> : <>
          <div className={`${layout.componentsFrame} ${componentSearch.trim() ? layout.filtered : ""}`} aria-label="Order components">
          <ProgressiveOrderGroups
          groups={groupedItems}
          mode={sortMode}
          query={componentSearch}
          sourceCount={group.items.length}
          onClearSearch={() => setComponentSearch("")}
          resetKey={JSON.stringify([group?.key, activeTab, sortMode, componentSearch])}
          renderItem={renderItem}
          />
          </div>
          <div className={layout.grandTotal} aria-label="Grand total for all components"><span>Grand Total</span><strong>{formatMoney(grandTotal)}</strong></div>
        </>}
        <OrderApprovalSignatureCards signatures={approvalSignatures}/>
      </div>
      </div>
      {redesigned ? approvalPanel : null}
      {historyOpen && canHistory && historyNumber ? <OrderHistoryTimeline key={historyNumber} number={historyNumber} label={group.orderIdLabel} audience="review" onClose={() => setHistoryOpen(false)} /> : null}
      <OrderDownloadModal
        open={downloadOpen}
        title={`Download ${group.orderIdLabel}`}
        defaultSignatureLabels={orderTypeKey(group.orderType) === "withdrawproducts" ? ["Received From", "Operations", "Storekeeper"] : ["Storekeeper", "Operations", "Delivered to"]}
        showSignatureOptions={!maintenance}
        showRepeatedComponentOptions={!maintenance}
        defaultRepeatedComponentMode="merge"
        onClose={() => setDownloadOpen(false)}
        onDownload={(options) => onExport({ ...options, sortMode }, group, activeTab)}
      />
    </div>
  </div>;
}

function PasswordModal({ state, busy, error, onCancel, onSubmit }) {
  const [password, setPassword] = useState("");
  useEffect(() => setPassword(""), [state?.action, state?.group?.key]);
  useEffect(() => {
    if (!state) return undefined;
    const onKey = (event) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, busy, onCancel]);
  if (!state) return null;
  const config = PASSWORD_ACTIONS[state.action];
  return <div className="co-submodal-overlay is-open req-edit-modal" aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
    <form className="co-submodal-dialog req-edit-dialog" role="dialog" aria-modal="true" onSubmit={(event) => { event.preventDefault(); onSubmit(password); }}>
      <button type="button" className="co-submodal-close" onClick={onCancel} aria-label="Close admin password dialog" />
      <div className="co-submodal-header req-edit-header"><div className={`req-edit-icon ${config.danger ? "req-edit-icon--danger" : ""}`}><ClassicOrderIcon name={config.icon} /></div><div><div className="co-submodal-title">{config.title}</div><div className="co-submodal-sub">{config.description}</div></div></div>
      <div className="co-submodal-body"><label className="co-submodal-label" htmlFor="review-admin-password">Admin password</label><input id="review-admin-password" className="co-submodal-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoFocus autoComplete="current-password" placeholder="••••••••" disabled={busy}/><div className="co-submodal-error" role="alert" aria-live="polite">{error}</div></div>
      <div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className={`ro-action-btn ${config.danger ? "ro-action-btn--danger" : "ro-action-btn--dark"}`} disabled={busy || !password.trim()}>{busy ? "Working…" : config.button}</button></div>
    </form>
  </div>;
}

function RejectionModal({ state, busy, error, onCancel, onSubmit }) {
  const [reason, setReason] = useState("");
  useEffect(() => setReason(""), [state?.key]);
  useEffect(() => {
    if (!state) return undefined;
    const onKey = (event) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, busy, onCancel]);
  if (!state) return null;
  return <div className="co-submodal-overlay is-open" aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}><form className="co-submodal-dialog reject-reason-dialog" role="dialog" aria-modal="true" onSubmit={(event) => { event.preventDefault(); onSubmit(reason); }}>
    <button type="button" className="co-submodal-close" onClick={onCancel} aria-label="Close rejected reason dialog" />
    <div className="co-submodal-header req-edit-header"><div className="req-edit-icon req-edit-icon--danger"><ClassicOrderIcon name="x-circle" /></div><div><div className="co-submodal-title">Rejected reason</div><div className="co-submodal-sub">Add the reason that should be saved with the rejected component{state.group ? "s" : ""}.</div></div></div>
    <div className="co-submodal-body"><label className="co-submodal-label" htmlFor="review-reject-reason">Reason</label><textarea id="review-reject-reason" className="co-submodal-textarea reject-reason-input" value={reason} onChange={(event) => setReason(event.target.value)} autoFocus disabled={busy}/><div className="co-submodal-error" role="alert" aria-live="polite">{error}</div></div>
    <div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className="ro-action-btn ro-action-btn--danger" disabled={busy || !reason.trim()}>{busy ? "Saving…" : "Reject"}</button></div>
  </form></div>;
}

function ReviewEditorModal({ state, busy, error, onCancel, onSubmit }) {
  const [approvals, setApprovals] = useState({});
  useEffect(() => {
    if (!state?.group) return;
    const next = {};
    state.group.items.forEach((item) => { next[text(item?.id)] = normalizeApproval(item?.approval ?? item?.svApproval ?? item?.sv_approval); });
    setApprovals(next);
  }, [state?.group?.key]);
  useEffect(() => {
    if (!state) return undefined;
    const onKey = (event) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, busy, onCancel]);
  if (!state?.group) return null;
  const choices = [
    { value: "Not Started", label: "Not started", icon: "pause-circle" },
    { value: "Approved", label: "Approved", icon: "check-circle" },
    { value: "Rejected", label: "Rejected", icon: "x-circle" },
  ];
  return <div className="co-submodal-overlay is-open sv-review-edit-modal" aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}><form className="co-submodal-dialog sv-review-edit-dialog next-review-editor-dialog" role="dialog" aria-modal="true" onSubmit={(event) => { event.preventDefault(); onSubmit(approvals); }}>
    <button type="button" className="co-submodal-close" onClick={onCancel} aria-label="Close review edit dialog" />
    <div className="co-submodal-header req-edit-header"><div className="req-edit-icon"><ClassicOrderIcon name="edit-2" /></div><div><div className="co-submodal-title">Edit review decision</div><div className="co-submodal-sub">Update the approval status for each component.</div></div></div>
    <div className="co-submodal-body"><div className="co-submodal-fields"><div className="co-submodal-field"><div className="co-submodal-label">Component approval status</div><div className="sv-review-edit-items">{state.group.items.map((item) => {
      const id = text(item?.id);
      const value = approvals[id] || "Not Started";
      const valueClass = value === "Approved" ? "is-approved" : value === "Rejected" ? "is-rejected" : "is-not-started";
      return <div className={`sv-review-edit-item next-review-edit-item ${valueClass}`} key={id}><div className="sv-review-edit-item__info"><div className="sv-review-edit-item__name">{text(item?.productName) || "Component"}</div><div className="sv-review-edit-item__sub">Qty: {formatQuantity(effectiveQuantity(item))}</div></div><div className="next-review-status-picker" role="radiogroup" aria-label={`Approval status for ${text(item?.productName) || "component"}`}>{choices.map((choice) => <button type="button" key={choice.value} className={`next-review-status-choice next-review-status-choice--${choice.value === "Approved" ? "approved" : choice.value === "Rejected" ? "rejected" : "pending"} ${value === choice.value ? "is-active" : ""}`} role="radio" aria-checked={value === choice.value} onClick={() => setApprovals((current) => ({ ...current, [id]: choice.value }))} disabled={busy}><ClassicOrderIcon name={choice.icon} /><span>{choice.label}</span></button>)}</div></div>;
    })}</div></div></div><div className="co-submodal-error" role="alert" aria-live="polite">{error}</div></div>
    <div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--light" onClick={onCancel} disabled={busy}>Cancel</button><button type="submit" className="ro-action-btn ro-action-btn--dark" disabled={busy}>{busy ? "Saving…" : "Confirm"}</button></div>
  </form></div>;
}

function RejectedReasonModal({ reason, onClose }) {
  useEffect(() => {
    if (!reason) return undefined;
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reason, onClose]);
  if (!reason) return null;
  return <div className="co-submodal-overlay is-open" aria-hidden="false" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><div className="co-submodal-dialog reject-reason-dialog" role="dialog" aria-modal="true"><button type="button" className="co-submodal-close" onClick={onClose} aria-label="Close rejected reason"/><div className="co-submodal-header req-edit-header"><div className="req-edit-icon req-edit-icon--danger"><ClassicOrderIcon name="x-circle"/></div><div><div className="co-submodal-title">Rejected reason</div><div className="co-submodal-sub">Reason saved with this rejected component.</div></div></div><div className="co-submodal-body"><div className="rejected-reason-view-text">{reason}</div></div><div className="co-submodal-actions"><button type="button" className="ro-action-btn ro-action-btn--dark" onClick={onClose}>Done</button></div></div></div>;
}

export default function OrdersReviewHeavyModals({
  selectedKey,
  selected,
  selectedSummary,
  detailLoadingKey,
  detailError,
  onRetryDetails,
  onCloseDetails,
  tab,
  busyIds,
  permissions = {},
  onQuantitySave,
  onDecision,
  onBulkDecision,
  onSignedChange,
  onPasswordAction,
  onReason,
  onExport,
  passwordState,
  passwordBusy,
  passwordError,
  onCancelPassword,
  onSubmitPassword,
  rejectionState,
  rejectionBusy,
  rejectionError,
  onCancelRejection,
  onSubmitRejection,
  editorState,
  editorBusy,
  editorError,
  onCancelEditor,
  onSubmitEditor,
  reasonView,
  onCloseReason,
  creatorState,
  onCloseCreator,
}) {
  return (
    <>
      {selectedKey && !selected ? (
        <ReviewDetailsLoadState
          group={selectedSummary}
          loading={detailLoadingKey === selectedKey}
          error={detailError}
          onRetry={onRetryDetails}
          onClose={onCloseDetails}
        />
      ) : null}
      {selected ? <ReviewDetailsModal
        group={selected}
        activeTab={tab}
        busyIds={busyIds}
        permissions={permissions}
        onClose={onCloseDetails}
        onQuantitySave={onQuantitySave}
        onDecision={onDecision}
        onBulkDecision={onBulkDecision}
        onSignedChange={onSignedChange}
        onPasswordAction={onPasswordAction}
        onReason={onReason}
        onExport={onExport}
      /> : null}
      <PasswordModal
        state={passwordState}
        busy={passwordBusy}
        error={passwordError}
        onCancel={onCancelPassword}
        onSubmit={onSubmitPassword}
      />
      <RejectionModal
        state={rejectionState}
        busy={rejectionBusy}
        error={rejectionError}
        onCancel={onCancelRejection}
        onSubmit={onSubmitRejection}
      />
      <ReviewEditorModal
        state={editorState}
        busy={editorBusy}
        error={editorError}
        onCancel={onCancelEditor}
        onSubmit={onSubmitEditor}
      />
      <RejectedReasonModal reason={reasonView} onClose={onCloseReason} />
      <UnifiedOrderCreatorPopover state={creatorState} onClose={onCloseCreator} />
    </>
  );
}
