"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import ConnectedOrderStatusTabs from "./ConnectedOrderStatusTabs";
import OrderPriorityBadge from "./OrderPriorityBadge";
import OrdersEmptyState from "./OrdersEmptyState";
import OrderTypeBadge from "./OrderTypeBadge";
import HandoffOrderDetail from "./HandoffOrderDetail";
import OrdersListLoading from "./OrdersListLoading";
import { PROCUREMENT_TABS, procurementCardState } from "../../lib/procurement-status.mjs";

const formatDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Africa/Cairo" });
const date = value => value && Number.isFinite(Date.parse(value)) ? formatDate.format(new Date(value)) : null;
const detailPanel = "procurement-status-panel";
const keyFor = order => order.referralId;

export default function ProcurementOrdersClient({ initial, number, warehouse = false }) {
  const [orders, setOrders] = useState(initial.orders);
  const [tab, setTab] = useState(initial.tab ?? (warehouse ? "purchased" : "not_started"));
  const [cursor, setCursor] = useState(initial.cursor);
  const [access, setAccess] = useState({canPurchase:initial.canPurchase,canReceive:initial.canReceive});
  const [error, setError] = useState(initial.error || "");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [selectedNumber, setSelectedNumber] = useState(null);
  const pending = useRef(null);
  const posting = useRef(false);
  const selected = orders.find(order => keyFor(order) === selectedNumber);

  useEffect(()=>()=>pending.current?.abort(),[]);
  const close = useCallback(()=>{setSelectedNumber(null);setActionError("");},[]);
  async function load(nextTab = tab, append = false) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const switchTab = tab !== nextTab;
    if (switchTab) {setTab(nextTab);setOrders([]);setCursor(null);close();}
    setBusy(true); setError("");
    const params = new URLSearchParams({tab:nextTab});
    if (number) params.set("number", number);
    if (append && cursor) params.set("cursor", cursor);
    if (warehouse) params.set("warehouse","1");
    try {
      const response = await fetch(`/next/api/orders/procurement?${params}`, { cache:"no-store", credentials:"same-origin", signal:controller.signal });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setOrders([]);setCursor(null);setAccess({});close();
      }
      if (!response.ok || !Array.isArray(data.orders)) throw new Error(data.error || "Could not load orders.");
      setOrders(previous => append ? [...new Map([...previous,...data.orders].map(order=>[keyFor(order),order])).values()] : data.orders);
      setCursor(data.cursor);
      setAccess({canPurchase:data.canPurchase,canReceive:data.canReceive});
      if (!append) setSelectedNumber(previous => data.orders.some(order=>keyFor(order)===previous) ? previous : null);
    } catch (failure) {if (!controller.signal.aborted) setError(failure.message || "Could not load orders.");}
    finally {if (pending.current===controller) {pending.current=null;setBusy(false);}}
  }
  const action = selected?.state === "not_started" && access.canPurchase && !warehouse ? "purchase" :
    selected?.state === "purchased" && access.canReceive && warehouse ? "receive" : null;

  async function confirm() {
    if (posting.current || !action || !selected) return;
    posting.current = true;setSaving(true);setActionError("");
    try {
      const response = await fetch("/next/api/orders/procurement", {
        method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,referralId:selected.referralId,revision:selected.revision,verified:true}),
      });
      const data = await response.json();
      if (response.status === 401 || response.status === 403) {
        setOrders([]);setCursor(null);setAccess({});close();setError(data.error || "You no longer have access.");return;
      }
      if (!response.ok || data.state !== (action==="purchase" ? "purchased" : "delivered")) {
        throw new Error(data.error || "Could not update order status.");
      }
      close();
      setOrders(previous=>previous.filter(order=>keyFor(order)!==selectedNumber));
      setNotice(action==="purchase" ? `ORD-${selected.orderNumber} marked Purchased. Waiting for Warehouse receipt.` : `Warehouse receipt confirmed for ORD-${selected.orderNumber}.`);
      await load(warehouse ? "purchased" : data.state);
    } catch (failure) {setActionError(failure.message || "Could not update order status.");}
    finally {posting.current=false;setSaving(false);}
  }

  return <section className="next-classic-orders-parity next-classic-operations-parity orders-workspace handoff-orders-workspace procurement-workspace"
    aria-label={warehouse ? "Receive Purchases" : "Procurement Orders"}>
    {!warehouse ? <ConnectedOrderStatusTabs tabs={PROCUREMENT_TABS} active={tab}
      onChange={next=>{setNotice("");load(next);}} label="Procurement Orders status" panelId={detailPanel}/> : null}
    <div className="procurement-toolbar">
      {warehouse ? <Link href="/warehouse-orders">Warehouse Orders</Link> :
        number ? <Link href="/procurement-orders">All orders</Link> : null}
      <button className="procurement-refresh" type="button" onClick={() => load()} disabled={busy || saving} title="Refresh" aria-label="Refresh orders">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.4 6M20 4v7h-7"/></svg>
      </button>
    </div>
    {notice ? <div className="orders-parity-success" role="status">{notice}</div> : null}
    {error ? <div className="oh-error" role="alert">{error}</div> : null}
    <section className="operations-orders-list-surface" id={!warehouse ? detailPanel : undefined} role={!warehouse ? "tabpanel" : undefined}
      aria-labelledby={!warehouse ? `${detailPanel}-tab-${tab}` : undefined} aria-label={warehouse ? "Awaiting Warehouse receipt" : undefined}>
      <div className="co-cards" aria-busy={busy}>
        {orders.map(order => {
          const count=order.items.length;
          const status=procurementCardState(order.state);
          const open=()=>{setActionError("");setSelectedNumber(keyFor(order));};
          return <article key={keyFor(order)} className="co-card next-operations-order-card procurement-order-card"
            role="button" tabIndex={0} aria-label={`Open ORD-${order.orderNumber}`} aria-haspopup="dialog"
            onClick={open} onKeyDown={event=>{
              if (event.target===event.currentTarget && (event.key==="Enter" || event.key===" ")) {
                event.preventDefault();open();
              }
            }}>
            <div className="co-top">
              <div className="co-main">
                <OrderTypeBadge type="Request Products"/>
                <div className="orders-workspace-order-info">
                  <div className="co-title">ORD-{order.orderNumber}</div>
                  <div className="orders-workspace-user">{count} {order.state==="not_started" ? "missing " : ""}{count===1 ? "item" : "items"}</div>
                  {date(order.delivery) ? <div className="orders-workspace-user">Delivery: {date(order.delivery)}</div> : null}
                </div>
              </div>
              <div className="next-operations-card-head-actions procurement-card-meta">
                <div className="next-operations-card-status"><span className="co-status-btn" style={status.style}>{status.label}</span></div>
                <OrderPriorityBadge value={order.priority || "Normal"}/>
              </div>
            </div>
          </article>;
        })}
        {!orders.length && busy ? <OrdersListLoading/> : null}
        {!orders.length && !busy && !error && !cursor ? (number
          ? <div className="procurement-none">No ORD-{number} records in this tab.</div> : <OrdersEmptyState/>) : null}
      </div>
      {cursor ? <div className="orders-workspace-load-more"><button className="oh-retry" type="button" disabled={busy} onClick={()=>load(tab,true)}>{busy ? "Loading…" : "Load more orders"}</button></div> : null}
    </section>
    {selected ? <HandoffOrderDetail key={keyFor(selected)} mode="procurement"
      order={{...selected,type:"Request Products",items:selected.items.map(item=>({...item,productName:item.name,idCode:item.code}))}}
      onClose={close} busy={saving}
      procurementAction={action} onProcurementConfirm={confirm} procurementError={actionError}/> : null}
  </section>;
}
