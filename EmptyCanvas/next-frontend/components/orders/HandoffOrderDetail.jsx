"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import WarehouseReturnReceiptForm from "./WarehouseReturnReceiptForm";
import WarehouseAvailabilityForm from "./WarehouseAvailabilityForm";
import WarehousePreparationForm from "./WarehousePreparationForm";
import ProcurementManagement from "./ProcurementManagement";
import AccountsSignatureConfirm from "./AccountsSignatureConfirm";
import { OrderApprovalSignatureCards, useOrderApprovalSignatures } from "./OrderApprovalSignatures";
import OrderProgressTrack from "./OrderProgressTrack";
import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderPriorityBadge from "./OrderPriorityBadge";
import OrderComponentSearch, { matchesOrderComponentSearch } from "./OrderComponentSearch";
import { groupOrderItems, OrderSortButton } from "./OrderGrouping";
import ProgressiveOrderGroups from "./ProgressiveOrderGroups";
import OrderHistoryTimeline, { HistoryIcon } from "./OrderHistoryTimeline";
import layout from "./OperationsOrderLayout.module.css";
import loadingStyles from "./HandoffOrderDetailLoading.module.css";
import { PROCUREMENT_SORT_OPTIONS, sortProcurementItems, PROCUREMENT_EXPORT_COLUMNS, PROCUREMENT_DEFAULT_COLUMNS } from "../../lib/procurement-status.mjs";
import { safeHandoffComponentUrl } from "../../lib/handoff-order-component-metadata.mjs";
import { WAREHOUSE_EXPORT_COLUMN_OPTIONS, WAREHOUSE_EXPORT_DEFAULT_COLUMNS } from "../../lib/warehouse-order-export-policy.mjs";

import { procurementGrandTotal, procurementMoney, procurementUnitPrice } from "../../lib/procurement-prices.mjs";

const OrderDownloadModal = dynamic(() => import("./OrderDownloadModal"), { ssr: false });
const typeBadges = {
  requestproducts: ["shopping-cart", "#22c55e", "#15803d"],
  withdrawproducts: ["log-out", "#ef4444", "#b91c1c"],
};
const shortageQuantity = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 });
const money = value => "EGP " + (Number(value) || 0).toLocaleString("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cost = item => Math.abs(Number(item.qty)||0) * Math.abs(Number(item.unitPrice)||0);
const date = (value, time = false) => {
  const d = new Date(value || "");
  return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat("en-GB", {day:"2-digit",month:"short",year:"numeric",timeZone:"Africa/Cairo",...(time ? {hour:"2-digit",minute:"2-digit"} : {})}).format(d) : "—";
};
const signatures = ["Storekeeper", "Operations", "Delivered to"];
const withdrawalSignatures = ["Received From", "Operations", "Storekeeper"];

function HandoffLoadingBody() {
  return <div className={loadingStyles.body}>
    <div className={loadingStyles.toolbar} aria-hidden="true"><i/><i/><i/></div>
    <div className="next-operations-order-modal-summary" aria-label="Order summary loading">
      {["Created Date", "Delivery Date", "Components", "Priority"].map(label =>
        <div key={label}><span>{label}</span><i className={loadingStyles.bar}/></div>)}
    </div>
    <div className={loadingStyles.track} aria-hidden="true"><i/><i/><i/><i/></div>
    <div className={layout.reason} dir="ltr"><span>Reason</span><i className={loadingStyles.bar}/></div>
    <div className={layout.componentsFrame} aria-hidden="true">
      {[0,1,2].map(row => <div className={loadingStyles.component} key={row}>
        <div><i className={loadingStyles.bar}/><i className={loadingStyles.sub}/></div><i className={loadingStyles.qty}/>
      </div>)}
    </div>
    <div className={loadingStyles.status} role="status" aria-live="polite"><i/>Loading order details…</div>
  </div>;
}

export default function HandoffOrderDetail({ mode, order, loading = false, permissions, canAct, busy, error, onClose, onConfirm, onSendToProcurement, onClearError, procurementAction, onProcurementConfirm, procurementError, procurementDownload = false, procurementHistory = false, procurementDetails = false, procurementManagement = null }) {
  const accounts = mode === "accounts";
  const procurement = mode === "procurement";
  const [icon, accent, accentDark] = typeBadges[String(order.type).toLowerCase().replace(/[^a-z0-9]/g, "")] || ["package", "#64748b", "#334155"];
  const headingId = `handoff-${mode}-order-title`;
  const withdrawalReturn = !accounts && !procurement && order.withdrawalReturn === true;
  const canReceiveWithdrawal = !loading && canAct && withdrawalReturn && permissions?.mark_ready === true &&
    order.state === "withdrawal_receiving" && order.items.some(item => Number(item.inTransitQty) > 0);
  const availabilityReview = !accounts && !procurement && order.state === "warehouse_review";
  const canAssess = !loading && canAct && availabilityReview && permissions?.mark_ready === true && order.items.length>0;
  const canDecide = canAssess || canReceiveWithdrawal || (!procurement && !loading && canAct && (accounts ? order.state === "pending_accounts" && permissions?.approve === true : order.state === "preparing" && permissions?.mark_ready === true && order.managedPreparation === true && order.items.some(item=>Number(item.toPrepareQty)>0)));
  const [confirming, setConfirming] = useState(false);
  const [confirmProcurement, setConfirmProcurement] = useState(false);
  const [procurementMenuTarget, setProcurementMenuTarget] = useState(null);
  const [referralOpen, setReferralOpen] = useState(false);
  const shortages = !accounts && !withdrawalReturn && order.state === "preparing"
    ? order.items.filter(item => Number(item.toPrepareQty) > 0) : [];
  const canRefer = canDecide && order.warehouseFirst !== true && order.availabilityReviewed !== true && shortages.length > 0 && order.procurement?.available === true &&
    !order.procurement.sentAt && typeof onSendToProcurement === "function";
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState(procurement ? "original" : "no-tag");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [missingLinkId, setMissingLinkId] = useState(null);
  const overlay = useRef(null);
  const close = useRef(null);
  const canHistory = !loading && (procurement ? procurementHistory : permissions?.history === true);
  const [pricing, setPricing] = useState(null);
  const [pricingRetry, setPricingRetry] = useState(0);
  const pricingKey = procurement && procurementDetails && !loading ? [order.referralId, order.state, order.revision].join(":") : "";
  const currentPricing = pricing?.key === pricingKey ? pricing : null;
  const prices = currentPricing?.prices;
  const procurementTotal = useMemo(() => procurementGrandTotal(order.items, prices), [order.items, prices]);
  useEffect(() => {
    if (!pricingKey) return;
    const controller = new AbortController();
    const [referralId, tab, revision] = pricingKey.split(":");
    const params = new URLSearchParams({referralId, tab, revision, view:"pricing"});
    fetch(`/next/api/orders/procurement/detail?${params}`, { cache:"no-store", credentials:"same-origin", signal:controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok || !result.prices || typeof result.prices !== "object" || Array.isArray(result.prices)) throw Error(result.error);
        if (!controller.signal.aborted) setPricing({key:pricingKey, prices:result.prices});
      })
      .catch(error => {
        if (!controller.signal.aborted) setPricing({key:pricingKey, error:error.message || "Could not load prices."});
      });
    return () => controller.abort();
  }, [pricingKey, pricingRetry]);
  const canExport = !loading && (procurement ? procurementDownload : permissions?.export === true);
  const { signatures: approvalSignatures, pending: signaturesPending } = useOrderApprovalSignatures({
    scope: mode, orderLabel: `ORD-${order.orderNumber}`,
    enabled: !loading && !procurement && permissions?.view_details === true && (permissions?.export === true || Boolean(order.accountsAt)),
    refreshKey: `${order.revision}:${order.accountsAt || ""}`,
  });
  const loadingContent = loading || signaturesPending;
  const matchingItems = useMemo(() => order.items.filter(item => matchesOrderComponentSearch(item, query)), [order.items, query]);
  const grouping = procurement ? "no-tag" : sortMode;
  const groups = useMemo(() => groupOrderItems(procurement ? sortProcurementItems(matchingItems,sortMode) : matchingItems, grouping),
    [matchingItems, sortMode, procurement, grouping]);
  const total = useMemo(() => order.items.reduce((sum,item) => sum + cost(item), 0), [order.items]);
  useLayoutEffect(() => {
    const el = overlay.current;
    const viewport = window.visualViewport;
    const update = () => {
      el?.style.setProperty("--operations-visible-height", `${Math.floor(Math.min(window.innerHeight, viewport?.height ?? window.innerHeight))}px`);
      el?.style.setProperty("--operations-visible-top", `${Math.floor(Math.max(0, viewport?.offsetTop ?? 0))}px`);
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
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (confirmProcurement && !busy) { setConfirmProcurement(false); return; }
      if (referralOpen && !busy) { setReferralOpen(false); onClearError?.(); return; }
      if (confirming && !busy) { setConfirming(false); onClearError?.(); return; }
      if (historyOpen && canHistory) { setHistoryOpen(false); return; }
      if (downloadOpen && canExport || document.querySelector(".order-sort-portal-scope")) return;
      if (!busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, busy, historyOpen, downloadOpen, canHistory, canExport, confirming, accounts, referralOpen, onClearError, confirmProcurement]);

  async function download(options) {
    const endpoint = procurement ? "/next/api/orders/procurement/export" : `/next/api/orders/${accounts ? "accounts" : "warehouse"}/export`;
    const body = procurement ? {referralId:order.referralId,state:order.state,revision:order.revision,kind:options.kind,columns:options.columns,includeFooterSignatures:options.includeFooterSignatures,sortMode} :
      {orderNumber:String(order.orderNumber),kind:options.kind,columns:options.columns,instruction:options.instruction,
        includeApprovalSignatures:options.includeApprovalSignatures,includeFooterSignatures:options.includeFooterSignatures,signatureLabels:options.signatureLabels,sortMode,...(accounts ? {showGrandTotal:options.showGrandTotal} : {})};
    const response = await fetch(endpoint, {
      method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Could not download order.");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = `ORD-${order.orderNumber}${procurement ? `-${order.state}` : ""}.${options.kind === "excel" ? "xlsx" : "pdf"}`;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const receivingWithdrawal = confirming && canReceiveWithdrawal;
  const preparing = !accounts && !withdrawalReturn && confirming && canDecide;
  const receiptTrigger = useRef(null);
  const wasReceiving = useRef(false);
  useEffect(() => {
    if (wasReceiving.current && !receivingWithdrawal) receiptTrigger.current?.focus({ preventScroll: true });
    wasReceiving.current = receivingWithdrawal;
  }, [receivingWithdrawal]);
  const purchasing = procurement && procurementAction==="purchase" && confirmProcurement;
  const nested = receivingWithdrawal || historyOpen && canHistory || downloadOpen && canExport;
  const renderItem = item => {
    const url = safeHandoffComponentUrl(item.url);
    const unit = procurementUnitPrice(prices,item.id);
    return <div className="co-item next-operations-order-item" key={item.id}>
      <div className="co-item-left">
        <div className="co-item-title">
          <div className="co-item-name">{item.name}</div>
          {url ? <a className="co-item-link" href={url} target="_blank" rel="noopener noreferrer" title="Open link" aria-label={`Open link for ${item.name}`}><ClassicOrderIcon name="external-link"/></a> :
            <button type="button" className="co-item-link handoff-component-link-missing" title="No saved product link"
              aria-label={`Product link unavailable for ${item.name}`} aria-expanded={missingLinkId === item.id}
              onClick={() => setMissingLinkId(previous => previous === item.id ? null : item.id)}><ClassicOrderIcon name="external-link"/></button>}
        </div>
        {procurement ? <>
          {procurementDetails && currentPricing ? <div className="co-item-sub">Unit: {unit === null ? "—" : procurementMoney(unit)} · Total: {unit === null ? "—" : procurementMoney(unit * Number(item.qty))}</div> : null}
          {item.code ? <div className="co-item-sub" dir="auto">{item.code}</div> : null}
        </> : withdrawalReturn ? <div className="co-item-sub">Received: {item.warehouseReceivedQty} · In transit: {item.inTransitQty} · Pending pickup: {item.pickupQty}</div>
          : <div className="co-item-sub">Unit: {money(item.unitPrice)} · Total: {money(cost(item))}</div>}
        {accounts && order.availabilityReviewed === true && Number.isFinite(Number(item.assessedReadyQty)) && item.assessedReadyQty != null ?
          <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:8,fontSize:12,fontWeight:700}}>
            <span style={{background:"#dcfce7",color:"#166534",borderRadius:8,padding:"4px 8px"}}>Ready: {shortageQuantity.format(item.assessedReadyQty)}</span>
            <span style={{background:"#ffedd5",color:"#9a3412",borderRadius:8,padding:"4px 8px"}}>To purchase: {shortageQuantity.format(item.assessedPurchaseQty)}</span>
          </div> : null}
        {!url && missingLinkId === item.id ? <small className="handoff-component-link-note" role="status">No link is saved for this component.</small> : null}
      </div>
      <div className={layout.quantity}>{procurement
        ? <><span>{order.state === "not_started" ? "Missing" : order.state === "delivered" ? "Received" : "Purchased"}</span><strong>{shortageQuantity.format(item.qty)}</strong></>
        : <><span>QTY</span><strong>{Math.abs(Number(item.qty)||0)}</strong></>}</div>
    </div>;
  };
  return <>
    {createPortal(<div className="next-classic-orders-parity next-classic-operations-parity handoff-detail-portal">
      <div ref={overlay} className={`co-modal-overlay is-open ${layout.operationsOverlay} handoff-detail-overlay`} onMouseDown={event => { if(event.target === event.currentTarget && !busy && !receivingWithdrawal) onClose(); }}>
      <section className={`co-modal-dialog next-operations-order-modal ${layout.redesign} handoff-detail-dialog`} role="dialog" aria-modal={nested ? undefined : true} aria-hidden={nested || undefined} inert={receivingWithdrawal || undefined} aria-labelledby={headingId} aria-busy={loadingContent || undefined}>
        <span className="co-modal-type-badge" style={{"--co-order-type-accent":accent,"--co-order-type-accent-dark":accentDark}} aria-hidden="true"><ClassicOrderIcon name={icon}/></span>
        {procurement && procurementManagement ? <div className="procurement-menu-slot" ref={setProcurementMenuTarget} /> : null}
        <button type="button" ref={close} className={layout.operationsClose} aria-label="Close order details" disabled={busy} onClick={onClose}><ClassicOrderIcon name="x"/></button>
        <div className="co-modal-header"><div className="co-modal-head-left"><div className="co-modal-status" id={headingId}>ORD-{order.orderNumber}</div></div></div>
        {purchasing ? <WarehousePreparationForm procurement prices={prices} key={order.revision} order={order} busy={busy}
          error={procurementError} onCancel={()=>setConfirmProcurement(false)}
          onConfirm={(_,quantities)=>onProcurementConfirm(quantities)}/> : preparing && availabilityReview ? <WarehouseAvailabilityForm order={order} busy={busy} error={error} onCancel={()=>{setConfirming(false);onClearError?.();}} onConfirm={onConfirm}/> : preparing ? <WarehousePreparationForm order={order} busy={busy} error={error} onCancel={()=>setConfirming(false)} onConfirm={onConfirm}/> : <>
        <div className="co-modal-scroll-region">
          {procurement && !loadingContent && procurementManagement ?
            <ProcurementManagement {...procurementManagement} order={order} busy={busy} menuTarget={procurementMenuTarget} /> : null}
          {loadingContent ? <HandoffLoadingBody/> : referralOpen && canRefer ? <section className="procurement-preview">
            <h2>Review shortages</h2>
            <p>Confirm that all available quantities have been marked ready. Only the shortages below will go to Procurement.</p>
            <ul>{shortages.map(item => <li key={item.id}>
              <strong dir="auto">{item.name}</strong>
              <span aria-label={`Missing quantity: ${item.toPrepareQty}`}>{item.toPrepareQty}</span>
            </li>)}</ul>
          </section> : <>
          <div className={layout.toolbar}>
            <OrderComponentSearch value={query} onChange={setQuery} disabled={busy} collapseOnToggle />
            {canExport ? <button type="button" className="ro-action-btn ro-action-btn--light" aria-label="Download" title="Download" disabled={busy} onClick={() => setDownloadOpen(true)}><ClassicOrderIcon name="download"/></button> : null}
            {canHistory ? <button type="button" className="ro-action-btn ro-action-btn--light" aria-label="Order history" title="History" aria-haspopup="dialog" disabled={busy} onClick={() => setHistoryOpen(true)}><HistoryIcon/></button> : null}
            <OrderSortButton value={sortMode} onChange={setSortMode} allowNoTag customOptions={procurement ? PROCUREMENT_SORT_OPTIONS : null}/>
          </div>
          <div className="next-operations-order-modal-summary" aria-label="Order summary">
            <div><span>{procurement ? "Referred Date" : "Created Date"}</span><strong>{date(procurement ? order.sentAt : order.created)}</strong></div>
            <div><span>Delivery Date</span><strong>{date(order.delivery)}</strong></div>
            <div><span>{procurement && order.state === "not_started" ? "Missing Items" : "Components"}</span><strong>{order.items.length}</strong></div>
            <div><span>Priority</span><OrderPriorityBadge value={order.priority || "Normal"}/></div>
          </div>
          {!procurement ? <OrderProgressTrack stage={order.orderProgressStage}/> : null}
          <div className="co-modal-body">
          {!procurement ? <div className={layout.reason} dir="ltr"><span>Reason</span><strong dir="auto">{order.reason || "—"}</strong></div> : null}
          <div className={`${layout.componentsFrame} ${query.trim() ? layout.filtered : ""}`} aria-label={procurement && order.state === "not_started" ? "Missing order components" : "Order components"}>
            <ProgressiveOrderGroups groups={groups} mode={grouping} query={query} sourceCount={order.items.length}
              onClearSearch={() => setQuery("")} resetKey={JSON.stringify([order.orderNumber, sortMode, query])} renderItem={renderItem}/>
          </div>
          {procurementDetails && procurement ? <>
            <div className={layout.grandTotal} aria-label="Grand total for all components in this tab">
              <span>Grand Total</span><strong>{!currentPricing ? "…" : procurementTotal === null ? "—" : procurementMoney(procurementTotal)}</strong>
            </div>
            {currentPricing?.error ? <div className="oh-error" role="status">{currentPricing.error}{" "}
              <button type="button" className="oh-retry" onClick={() => {setPricing(null);setPricingRetry(n=>n+1);}}>Retry prices</button>
            </div> : prices && procurementTotal === null ? <small className="co-item-sub" role="status">A saved price is missing for one or more components.</small> : null}
          </> : null}
          {!procurement && !withdrawalReturn ? <div className={layout.grandTotal} aria-label="Grand total for all components"><span>Grand Total</span><strong>{money(total)}</strong></div> : null}
          {!accounts && order.state==="preparing" && !order.managedPreparation ? <div className="oh-error" role="status">Install the Warehouse preparation database update to select ready quantities.</div> : null}
          {order.accountsAt && !approvalSignatures.some(signature => signature.role === "accounts") ? <div className="oh-audit"><strong>✓ Approved by Accounts</strong><span>{order.accountsBy} · {date(order.accountsAt,true)}</span></div> : null}
          {order.availabilityReviewed ? <div className="oh-audit"><strong>✓ Warehouse availability reviewed</strong><span>{order.availabilityBy} · {date(order.availabilityAt,true)}</span></div> : null}
          {order.warehouseAt ? <div className="oh-audit"><strong>✓ {order.managedPreparation ? "Last preparation" : "Ready for Pickup"}</strong><span>{order.warehouseBy} · {date(order.warehouseAt,true)}</span></div> : null}
          {order.collectedAt ? <div className="oh-audit"><strong>✓ {order.managedPreparation ? "Collection recorded" : "Collected by Operations"}</strong><span>{date(order.collectedAt,true)}</span></div> : null}
          {order.procurement?.sentAt && shortages.length > 0 ? <div className="oh-audit" role="status">
            <strong>✓ Sent to Procurement</strong><span>{date(order.procurement.sentAt,true)}</span>
          </div> : null}
          <OrderApprovalSignatureCards signatures={approvalSignatures}/>
          </div>
          </>}
        </div>
        {procurement && procurementAction ? <footer className="oh-action-footer">
          {procurementError ? <p className="oh-error" role="alert">{procurementError}</p> : null}
          <button className="oh-primary" type="button" disabled={busy} onClick={()=>setConfirmProcurement(true)}>
            Mark as Purchased
          </button>
        </footer> : null}
        {!loadingContent && (canDecide || error) ? <footer className="oh-action-footer">
          {error && !receivingWithdrawal ? <p className="oh-error" role="alert">{error}</p> : null}
          {referralOpen && canRefer ? <div className="oh-confirm"><div>
            <button type="button" disabled={busy} onClick={() => {setReferralOpen(false); onClearError?.();}}>Cancel</button>
            <button type="button" className="oh-primary oh-procurement-button" disabled={busy} onClick={async () => {
              if (await onSendToProcurement(order)) setReferralOpen(false);
            }}>{busy ? "Sending…" : "Confirm Send"}</button>
          </div></div> : canDecide ? confirming && accounts ?
            <AccountsSignatureConfirm key={order.revision} orderNumber={String(order.orderNumber)} revision={order.revision} busy={busy}
              onCancel={() => {setConfirming(false); onClearError?.();}} onConfirm={version => onConfirm(order, version)} /> : <div className={canRefer ? "oh-preparation-actions" : undefined}>
              <button type="button" ref={withdrawalReturn ? receiptTrigger : undefined} className="oh-primary" disabled={busy} onClick={() => {onClearError?.(); setConfirming(true);}}>{accounts ? "Sign & Approve" : withdrawalReturn ? "Received in Warehouse" : availabilityReview ? "Review availability" : "Mark as Ready for Pickup"}</button>
              {canRefer ? <button type="button" className="oh-primary oh-procurement-button" disabled={busy} onClick={() => {
                onClearError?.(); setReferralOpen(true);
              }}>Send to Procurement</button> : null}
            </div> : null}
        </footer> : null}
        </>}
      </section>
    </div></div>, document.body)}
    {receivingWithdrawal ? <WarehouseReturnReceiptForm key={order.revision} order={order} busy={busy} error={error}
      onCancel={() => {if (!busy) {setConfirming(false); onClearError?.();}}} onConfirm={onConfirm}/> : null}
    {historyOpen && canHistory ? <OrderHistoryTimeline number={String(order.orderNumber)} label={`ORD-${order.orderNumber}`} audience={procurement ? "procurement" : accounts ? "accounts" : "warehouse"} referralId={procurement ? order.referralId : undefined} onClose={() => setHistoryOpen(false)}/> : null}
    {downloadOpen && canExport ? createPortal(<OrderDownloadModal open title={`Download ORD-${order.orderNumber}`}
      defaultSignatureLabels={String(order.type).toLowerCase().includes("withdraw") ? withdrawalSignatures : signatures}
      showGrandTotalOption={accounts} defaultIncludeFooterSignatures={!procurement} showApprovalSignatureOption={!procurement}
      signaturesHelp={procurement ? "Adds blank Procurement and Warehouse signing fields." : ""} showSignatureOptions={!procurement} showInstructionOptions={!procurement}
      columnOptions={procurement ? PROCUREMENT_EXPORT_COLUMNS : accounts ? undefined : WAREHOUSE_EXPORT_COLUMN_OPTIONS}
      defaultColumns={procurement ? PROCUREMENT_DEFAULT_COLUMNS : accounts ? undefined : WAREHOUSE_EXPORT_DEFAULT_COLUMNS} onClose={() => setDownloadOpen(false)} onDownload={download}/>, document.body) : null}
  </>;
}
