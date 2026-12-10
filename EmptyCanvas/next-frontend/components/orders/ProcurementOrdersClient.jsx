"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderPriorityBadge from "./OrderPriorityBadge";
import OrdersEmptyState from "./OrdersEmptyState";
import OrderTypeBadge from "./OrderTypeBadge";
import HandoffOrderDetail from "./HandoffOrderDetail";
import OrdersListLoading from "./OrdersListLoading";

const formatDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Africa/Cairo" });
const date = value => value && Number.isFinite(Date.parse(value)) ? formatDate.format(new Date(value)) : null;

export default function ProcurementOrdersClient({ initial, number }) {
  const [orders, setOrders] = useState(initial.orders);
  const [cursor, setCursor] = useState(initial.cursor);
  const [error, setError] = useState(initial.error || "");
  const [busy, setBusy] = useState(false);
  const [selectedNumber, setSelectedNumber] = useState(null);
  const selected = orders.find(order => order.orderNumber === selectedNumber);
  const pending = useRef(false);
  async function load(append = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError("");
    const params = new URLSearchParams();
    if (number) params.set("number", number);
    if (append && cursor) params.set("cursor", cursor);
    try {
      const response = await fetch(`/next/api/orders/procurement?${params}`, { cache: "no-store", credentials: "same-origin" });
      const data = await response.json();
      if (response.status === 401 || response.status === 403) {
        setOrders([]); setCursor(null); setSelectedNumber(null);
      }
      if (!response.ok || !Array.isArray(data.orders)) throw new Error(data.error || "Could not load shortages.");
      setOrders(previous => append ? [...new Map([...previous, ...data.orders].map(order => [order.orderNumber, order])).values()] : data.orders);
      setCursor(data.cursor);
      if (!append) setSelectedNumber(previous => data.orders.some(order => order.orderNumber === previous) ? previous : null);
    } catch (failure) { setError(failure.message || "Could not load shortages."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section className="next-classic-orders-parity next-classic-operations-parity orders-workspace handoff-orders-workspace procurement-workspace" aria-label="Procurement Orders">
    <div className="procurement-toolbar">
      {number ? <Link href="/procurement-orders">All shortages</Link> : null}
      <button className="procurement-refresh" type="button" onClick={() => load()} disabled={busy} title="Refresh" aria-label="Refresh shortages"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.4 6M20 4v7h-7"/></svg></button>
    </div>
    {error && <div className="oh-error" role="alert">{error}</div>}
    <section className="operations-orders-list-surface" aria-label="Orders with shortages">
      <div className="co-cards" aria-busy={busy}>
        {orders.map(order => {
          const count = order.items.length;
          const open = () => setSelectedNumber(order.orderNumber);
          return <article key={order.orderNumber} className="co-card next-operations-order-card procurement-order-card"
            role="button" tabIndex={0} aria-label={`Open ORD-${order.orderNumber}`} aria-haspopup="dialog"
            onClick={open} onKeyDown={event => {
              if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault(); open();
              }
            }}>
            <div className="co-top">
              <div className="co-main">
                <OrderTypeBadge type="Request Products"/>
                <div className="orders-workspace-order-info">
                  <div className="co-title">ORD-{order.orderNumber}</div>
                  {date(order.delivery) ? <div className="orders-workspace-user">Delivery: {date(order.delivery)}</div> : null}
                </div>
              </div>
              <div className="next-operations-card-head-actions procurement-card-meta">
                <div className="next-operations-card-status"><span className="co-status-btn" style={{"--tag-bg":"#FEF3C7","--tag-fg":"#92400E","--tag-border":"#FDE68A"}}>{count} missing {count === 1 ? "item" : "items"}</span></div>
                <OrderPriorityBadge value={order.priority || "Normal"}/>
              </div>
            </div>
          </article>;
        })}
        {!orders.length && busy ? <OrdersListLoading/> : null}
        {!orders.length && !busy && !error && !cursor && (number
          ? <div className="procurement-none">No outstanding shortages for ORD-{number}.</div> : <OrdersEmptyState/>)}
      </div>
      {cursor && <div className="orders-workspace-load-more"><button className="oh-retry" type="button" disabled={busy} onClick={() => load(true)}>{busy ? "Loading…" : "Load more orders"}</button></div>}
    </section>
    {selected ? <HandoffOrderDetail key={selected.orderNumber} mode="procurement"
      order={{...selected, type: "Request Products",
        items: selected.items.map(item => ({...item, productName: item.name, idCode: item.code}))}}
      onClose={() => setSelectedNumber(null)}/> : null}
  </section>;
}
