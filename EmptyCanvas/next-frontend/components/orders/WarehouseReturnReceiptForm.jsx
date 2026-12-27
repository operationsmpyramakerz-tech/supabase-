"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import layout from "./OperationsOrderLayout.module.css";
import ClassicOrderIcon from "./ClassicOrderIcon";
import { OrderQuantityFooter, OrderQuantityRow, OrderQuantitySearch, OrderQuantitySummary } from "./OrderQuantityFormParts";
import { preparationQuantities } from "../../lib/warehouse-preparation-policy.mjs";

const format = n => String(Math.round(Number(n) * 1e6) / 1e6);

export default function WarehouseReturnReceiptForm({ order, busy, error, onCancel, onConfirm }) {
  const [draft, setDraft] = useState({});
  const [search, setSearch] = useState("");
  const titleId = useId();
  const overlay = useRef(null);
  const sheet = useRef(null);
  const close = useRef(null);

  // Only quantities already collected by Operations can be received here.
  // Reuse the existing precision validation, retaining the original row IDs.
  const items = order.items.filter(item => Number(item.inTransitQty) > 0)
    .map(item => ({ ...item, toPrepareQty: Number(item.inTransitQty) }));
  const quantities = preparationQuantities(items, draft);
  const selected = items.filter(item => Number(draft[item.id]) > 0).length;
  const all = items.length > 0 && items.every(item => Number(draft[item.id]) === item.toPrepareQty);
  const query = search.trim().toLowerCase();
  const visible = items.filter(item => [item.name, item.idCode, item.code].some(value =>
    String(value ?? "").toLowerCase().includes(query)));
  const setQty = (id, value) => setDraft(old => ({ ...old, [id]: value }));
  const valid = quantities !== null && Object.keys(quantities).length > 0;

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const update = () => {
      overlay.current?.style.setProperty("--operations-visible-height", `${Math.floor(Math.min(window.innerHeight, viewport?.height ?? window.innerHeight))}px`);
      overlay.current?.style.setProperty("--operations-visible-top", `${Math.floor(Math.max(0, viewport?.offsetTop ?? 0))}px`);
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
  }, []);

  useEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, []);

  // The underlying order dialog is inert while this receipt sheet is active.
  function keepFocus(event) {
    if (event.key !== "Tab") return;
    const controls = [...(sheet.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), a[href]') || [])]
      .filter(element => element.getClientRects().length > 0);
    if (!controls.length) { event.preventDefault(); sheet.current?.focus(); return; }
    const first = controls[0], last = controls[controls.length - 1];
    if ((event.shiftKey && document.activeElement === first) ||
        (!event.shiftKey && document.activeElement === last) ||
        !sheet.current?.contains(document.activeElement)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  return createPortal(<div className="next-classic-orders-parity next-classic-operations-parity handoff-detail-portal operations-receive-portal warehouse-return-receive-portal">
    <div ref={overlay} className={`co-modal-overlay is-open ${layout.operationsOverlay} handoff-detail-overlay`}
      onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
      <section ref={sheet} tabIndex={-1} className={`co-modal-dialog next-operations-order-modal ${layout.redesign} handoff-detail-dialog operations-receive-sheet`}
        role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy || undefined} onKeyDown={keepFocus}>
        <span className="co-modal-type-badge" style={{"--co-order-type-accent":"#ef4444","--co-order-type-accent-dark":"#b91c1c"}} aria-hidden="true"><ClassicOrderIcon name="log-out"/></span>
        <button ref={close} type="button" className={layout.operationsClose} aria-label="Close receipt" onClick={onCancel} disabled={busy}><ClassicOrderIcon name="x"/></button>
        <div className="co-modal-header"><div className="co-modal-head-left"><div className="co-modal-status" id={titleId}>ORD-{order.orderNumber}<span className="oh-receive-sr"> Receive components in Warehouse</span></div></div></div>
        <form className="oh-preparation-form oh-receive-form" onSubmit={event => {
          event.preventDefault();
          if (!busy && valid) onConfirm(order, quantities);
        }}>
          <div className="oh-preparation-scroll">
            <OrderQuantitySearch value={search} onChange={setSearch} disabled={busy}/>
            <OrderQuantitySummary selected={selected} total={items.length} checked={all} disabled={busy || !items.length}
              label="Receive all" onChange={checked => setDraft(checked ? Object.fromEntries(items.map(item => [item.id, format(item.toPrepareQty)])) : {})}/>
            <div className="oh-preparation-list">{visible.length ? visible.map(item => {
              const limit = item.toPrepareQty;
              const qty = Number(draft[item.id] ?? "");
              const full = qty === limit;
              const invalid = !Number.isFinite(qty) || qty < 0 || qty > limit || qty > 1e9 || Math.abs(qty * 1e6 - Math.round(qty * 1e6)) > 1e-5;
              return <OrderQuantityRow key={item.id} name={item.name || "Component"} url={item.url}
                code={String(item.idCode ?? item.code ?? "").trim()} checked={full} selected={qty > 0} disabled={busy}
                checkboxLabel={`Receive full available quantity for ${item.name}`}
                onToggle={checked => setQty(item.id, checked ? format(limit) : "")}
                limit={limit} limitLabel="Available" limitDisplay={format(limit)}
                inputLabel="Received" inputAriaLabel={`Quantity received now for ${item.name}`}
                value={draft[item.id] ?? ""} invalid={invalid} onValueChange={value => setQty(item.id, value)}/>;
            }) : <p>No components match your search.</p>}</div>
            {quantities === null ? <p className="oh-error" role="alert">Enter a valid quantity within the available balance (up to 6 decimal places).</p> : null}
          </div>
          <OrderQuantityFooter error={error} busy={busy} disabled={!valid} onCancel={onCancel}
            submitLabel="Confirm receipt" busyLabel="Receiving…"/>
        </form>
      </section>
    </div>
  </div>, document.body);
}
