"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderPriorityBadge from "./OrderPriorityBadge";
import OrdersEmptyState from "./OrdersEmptyState";

const formatQty = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 });
const formatDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Africa/Cairo" });
const date = value => value && Number.isFinite(Date.parse(value)) ? formatDate.format(new Date(value)) : null;

export default function ProcurementOrdersClient({ initial, number }) {
  const [orders, setOrders] = useState(initial.orders);
  const [cursor, setCursor] = useState(initial.cursor);
  const [error, setError] = useState(initial.error || "");
  const [busy, setBusy] = useState(false);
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
      if (!response.ok || !Array.isArray(data.orders)) throw new Error(data.error || "Could not load shortages.");
      setOrders(previous => append ? [...new Map([...previous, ...data.orders].map(order => [order.orderNumber, order])).values()] : data.orders);
      setCursor(data.cursor);
    } catch (failure) { setError(failure.message || "Could not load shortages."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section className="next-classic-orders-parity next-classic-operations-parity orders-workspace handoff-orders-workspace procurement-workspace" aria-label="Procurement Orders">
    <div className="procurement-toolbar">
      {number ? <Link href="/procurement-orders">All shortages</Link> : <strong>Warehouse shortages</strong>}
      <button className="ro-action-btn ro-action-btn--light" type="button" onClick={() => load()} disabled={busy} title="Refresh" aria-label="Refresh shortages"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.4 6M20 4v7h-7"/></svg></button>
    </div>
    {error && <div className="oh-error" role="alert">{error}</div>}
    {!orders.length && !busy && !error && !cursor && (number
      ? <div className="procurement-none">No outstanding shortages for ORD-{number}.</div> : <OrdersEmptyState/>)}
    <div className="procurement-orders" aria-busy={busy}>
      {orders.map(order => <article className="procurement-order" key={order.orderNumber}>
        <header><div><h2>ORD-{order.orderNumber}</h2>
          {date(order.delivery) && <span>Delivery: {date(order.delivery)}</span>}</div>
          <OrderPriorityBadge value={order.priority || "Normal"}/>
        </header>
        <ul aria-label={`Missing components for ORD-${order.orderNumber}`}>
          {order.items.map(item => <li key={item.id}>
            <div className="procurement-item-text">
              <div className="procurement-item-title"><strong dir="auto">{item.name}</strong>
                {item.url && <a className="co-item-link" href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Open link for ${item.name}`}><ClassicOrderIcon name="external-link"/></a>}
              </div>{item.code && <small>{item.code}</small>}
            </div>
            <div className="procurement-quantity"><span>Missing</span><strong>{formatQty.format(item.qty)}</strong></div>
          </li>)}
        </ul>
      </article>)}
    </div>
    {cursor && <div className="orders-workspace-load-more"><button className="oh-retry" type="button" disabled={busy} onClick={() => load(true)}>{busy ? "Loading…" : "Load more orders"}</button></div>}
  </section>;
}
