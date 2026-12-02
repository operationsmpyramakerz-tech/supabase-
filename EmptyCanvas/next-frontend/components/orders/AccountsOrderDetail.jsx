"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import OrderTypeBadge from "./OrderTypeBadge";
import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderPriorityBadge from "./OrderPriorityBadge";
import OrderComponentSearch, { matchesOrderComponentSearch } from "./OrderComponentSearch";
import { groupOrderItems, OrderSortButton } from "./OrderGrouping";
import ProgressiveOrderGroups from "./ProgressiveOrderGroups";
import OrderHistoryTimeline, { HistoryIcon } from "./OrderHistoryTimeline";
import layout from "./OperationsOrderLayout.module.css";
import { handoffDisplayLabel, handoffDisplayState } from "../../lib/order-handoff-view.mjs";

const OrderDownloadModal = dynamic(() => import("./OrderDownloadModal"), { ssr: false });
const stepIcons = [["Review", "eye"], ["Accounts", "activity"], ["Warehouse", "truck"], ["Operations", "home"]];
const money = value => "EGP " + (Number(value) || 0).toLocaleString("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cost = item => Math.abs(Number(item.qty)||0) * Math.abs(Number(item.unitPrice)||0);
const date = (value, time = false) => {
  const d = new Date(value || "");
  return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat("en-GB", {day:"2-digit",month:"short",year:"numeric",timeZone:"Africa/Cairo",...(time ? {hour:"2-digit",minute:"2-digit"} : {})}).format(d) : "—";
};
const safeUrl = value => { try { const u = new URL(value); return ["https:","http:"].includes(u.protocol) ? u.href : ""; } catch { return ""; } };
const signatures = ["Storekeeper", "Operations", "Delivered to"];
const withdrawalSignatures = ["Received From", "Operations", "Storekeeper"];

export default function AccountsOrderDetail({ order, permissions, canAct, busy, error, onClose, onConfirm }) {
  const [confirming, setConfirming] = useState(false);
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState("no-tag");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const overlay = useRef(null);
  const close = useRef(null);
  const canHistory = permissions?.history === true;
  const canExport = permissions?.export === true;
  const currentStage = ["pending_accounts","preparing","ready","collected"].indexOf(order.state);
  const matchingItems = useMemo(() => order.items.filter(item => matchesOrderComponentSearch(item, query)), [order.items, query]);
  const groups = useMemo(() => groupOrderItems(matchingItems, sortMode), [matchingItems, sortMode]);
  const total = useMemo(() => order.items.reduce((sum,item) => sum + cost(item), 0), [order.items]);
  useLayoutEffect(() => {
    const el = overlay.current;
    const viewport = window.visualViewport;
    const update = () => {
      el?.style.setProperty("--accounts-visible-height", `${Math.floor(Math.min(window.innerHeight, viewport?.height ?? window.innerHeight))}px`);
      el?.style.setProperty("--accounts-visible-top", `${Math.floor(Math.max(0, viewport?.offsetTop ?? 0))}px`);
    };
    update(); window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update); viewport?.addEventListener("scroll", update);
    return () => { window.removeEventListener("resize", update); viewport?.removeEventListener("resize", update); viewport?.removeEventListener("scroll", update); };
  }, []);
  useEffect(() => {
    const active = document.activeElement;
    close.current?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; if (active instanceof HTMLElement && active.isConnected) active.focus(); };
  }, []);
  useEffect(() => {
    const onKey = event => {
      if (event.key !== "Escape") return;
      if (historyOpen && canHistory) { setHistoryOpen(false); return; }
      if (downloadOpen && canExport || document.querySelector(".order-sort-portal-scope")) return;
      if (!busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, busy, historyOpen, downloadOpen, canHistory, canExport]);

  async function download(options) {
    const response = await fetch("/next/api/orders/accounts/export", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderNumber: String(order.orderNumber), kind: options.kind,
        columns: options.columns, instruction: options.instruction, signatureLabels: options.signatureLabels,
        sortMode, showGrandTotal: options.showGrandTotal }),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Could not download order.");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = `ORD-${order.orderNumber}.${options.kind === "excel" ? "xlsx" : "pdf"}`;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const nested = historyOpen && canHistory || downloadOpen && canExport;
  const renderItem = item => <div className="oh-component" key={item.id}>
    <div><strong>{item.name}{safeUrl(item.url) ? <> <a href={safeUrl(item.url)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${item.name}`}><ClassicOrderIcon name="external-link"/></a></> : null}</strong>
      <small>Unit: {money(item.unitPrice)} · Total: {money(cost(item))}</small></div>
    <div className="oh-qty"><small>QTY</small><strong>{Math.abs(Number(item.qty)||0)}</strong></div>
  </div>;
  return <>
    {createPortal(<div ref={overlay} className="oh-overlay oh-overlay--accounts" onMouseDown={event => { if(event.target === event.currentTarget && !busy) onClose(); }}>
      <section className="oh-dialog oh-dialog--accounts" role="dialog" aria-modal={nested ? undefined : true} aria-hidden={nested || undefined} aria-label={`Order ORD-${order.orderNumber}`}>
        <header className="oh-dialog-header">
          <div className="oh-dialog-icon"><OrderTypeBadge type={order.type}/></div>
          <h2>ORD-{order.orderNumber}</h2>
          <button type="button" ref={close} className="oh-close" aria-label="Close order" disabled={busy} onClick={onClose}><ClassicOrderIcon name="x"/></button>
        </header>
        <div className="oh-dialog-scroll">
          <div className="oh-accounts-tools">
            <OrderComponentSearch value={query} onChange={setQuery} disabled={busy} collapseOnToggle />
            {canExport ? <button type="button" className="ro-action-btn ro-action-btn--light" aria-label="Download" title="Download" disabled={busy} onClick={() => setDownloadOpen(true)}><ClassicOrderIcon name="download"/></button> : null}
            {canHistory ? <button type="button" className="ro-action-btn ro-action-btn--light" aria-label="Order history" title="History" aria-haspopup="dialog" disabled={busy} onClick={() => setHistoryOpen(true)}><HistoryIcon/></button> : null}
            <OrderSortButton value={sortMode} onChange={setSortMode} allowNoTag/>
          </div>
          <div className="oh-accounts-context"><span className="oh-owner">{order.owner || "Unknown user"} · {order.type}</span>
            <span role="status" className={`oh-status oh-${handoffDisplayState(order.state, "accounts")}`}>{handoffDisplayLabel(order.state, "accounts")}</span></div>
          <div className="oh-metadata">{[["Created date",date(order.created)],["Delivery date",date(order.delivery)],["Components",order.items.length],["Priority",<OrderPriorityBadge value={order.priority || "Normal"}/>]].map(([k,v]) => <div key={k}><small>{k}</small>{k==="Priority" ? v : <strong>{v}</strong>}</div>)}</div>
          <div className="oh-steps" aria-label={handoffDisplayLabel(order.state, "accounts")}>
            {stepIcons.map(([label, icon],i) => <div className="oh-step-unit" key={label}>
              {i>0 ? <span className={i<=currentStage+1?"oh-step-line oh-step-line-done":"oh-step-line"} aria-hidden="true"/> : null}
              <span className={i<=currentStage+1?"oh-step oh-step-done":"oh-step"} title={label} aria-label={label}><ClassicOrderIcon name={icon}/></span>
            </div>)}
          </div>
          <div className="oh-reason"><strong>REASON</strong><span dir="auto">{order.reason || "—"}</span></div>
          <div className={`oh-components ${layout.componentsFrame} ${query.trim() ? layout.filtered : ""}`}>
            <ProgressiveOrderGroups groups={groups} mode={sortMode} query={query} sourceCount={order.items.length}
              onClearSearch={() => setQuery("")} resetKey={JSON.stringify([order.orderNumber, sortMode, query])} renderItem={renderItem}/>
          </div>
          <div className="oh-total" aria-label="Grand total for all components"><strong>Grand Total</strong><strong>{money(total)}</strong></div>
          {order.accountsAt ? <div className="oh-audit"><strong>✓ Approved by Accounts</strong><span>{order.accountsBy} · {date(order.accountsAt,true)}</span></div> : null}
          {order.warehouseAt ? <div className="oh-audit"><strong>✓ Ready for Pickup</strong><span>{order.warehouseBy} · {date(order.warehouseAt,true)}</span></div> : null}
          {order.collectedAt ? <div className="oh-audit"><strong>✓ Collected by Operations</strong><span>{date(order.collectedAt,true)}</span></div> : null}
          {error ? <p className="oh-error" role="alert">{error}</p> : null}
          {order.state === "pending_accounts" && canAct && permissions?.approve === true ? confirming ?
            <div className="oh-confirm"><strong>Confirm financial approval?</strong><div>
              <button type="button" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
              <button type="button" className="oh-primary" disabled={busy} onClick={() => onConfirm(order)}>{busy ? "Saving…" : "Confirm"}</button>
            </div></div> : <button type="button" className="oh-primary" disabled={busy} onClick={() => setConfirming(true)}>Approve</button> : null}
        </div>
      </section>
    </div>, document.body)}
    {historyOpen && canHistory ? <OrderHistoryTimeline number={String(order.orderNumber)} label={`ORD-${order.orderNumber}`} audience="accounts" onClose={() => setHistoryOpen(false)}/> : null}
    {downloadOpen && canExport ? createPortal(<OrderDownloadModal open title={`Download ORD-${order.orderNumber}`}
      defaultSignatureLabels={String(order.type).toLowerCase().includes("withdraw") ? withdrawalSignatures : signatures}
      showGrandTotalOption onClose={() => setDownloadOpen(false)} onDownload={download}/>, document.body) : null}
  </>;
}
