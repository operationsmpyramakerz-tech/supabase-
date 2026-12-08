"use client";
import { useState } from "react";
import layout from "./OperationsOrderLayout.module.css";

export default function WarehouseReturnReceiptForm({ order, busy, error, onCancel, onConfirm }) {
  const [draft, setDraft] = useState({});
  const items = order.items.filter(item => Number(item.inTransitQty) > 0);
  const entries = items.filter(item => String(draft[item.id] ?? "").trim() !== "");
  const quantities = Object.fromEntries(entries.filter(item => Number(draft[item.id]) > 0)
    .map(item => [item.id, Number(draft[item.id])]));
  const valid = Object.keys(quantities).length > 0 && entries.every(item => {
    const qty = Number(draft[item.id]);
    return Number.isFinite(qty) && qty >= 0 && qty <= Number(item.inTransitQty);
  });
  return <form onSubmit={event => { event.preventDefault(); if (valid && !busy) onConfirm(order, quantities); }}>
    <div className="co-modal-scroll-region">
      <div className="co-modal-body">
        <h3>Receive from Operations</h3>
        <p>Record only what physically arrived. The balance stays in transit.</p>
        {items.map(item => <label className="co-item next-operations-order-item" key={item.id}>
          <div className="co-item-left"><strong>{item.name}</strong>
            <small className="co-item-sub">In transit: {item.inTransitQty} · Already received: {item.warehouseReceivedQty}</small>
          </div>
          <div className={layout.quantity}><span>Received now</span><input className="co-submodal-input" type="number"
            min="0" max={item.inTransitQty} step="0.000001" inputMode="decimal"
            value={draft[item.id] ?? ""} placeholder="0" disabled={busy}
            aria-label={`Quantity received now for ${item.name}`}
            onChange={event => setDraft(old => ({ ...old, [item.id]: event.target.value }))}/></div>
        </label>)}
      </div>
    </div>
    <footer className="oh-action-footer">
      {error ? <p className="oh-error" role="alert">{error}</p> : null}
      <div className="oh-confirm"><button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className="oh-primary" type="submit" disabled={busy || !valid}>{busy ? "Saving…" : "Confirm Warehouse receipt"}</button></div>
    </footer>
  </form>;
}
