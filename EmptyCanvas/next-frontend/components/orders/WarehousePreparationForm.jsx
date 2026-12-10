"use client";
import { useState } from "react";
import { OrderQuantityFooter, OrderQuantityRow, OrderQuantitySearch, OrderQuantitySummary } from "./OrderQuantityFormParts";
import { preparationQuantities } from "../../lib/warehouse-preparation-policy.mjs";

import { procurementMoney, procurementUnitPrice } from "../../lib/procurement-prices.mjs";

const fmt = n => String(Math.round((Number(n) || 0) * 1e6) / 1e6);

export default function WarehousePreparationForm({ order, busy, error, onCancel, onConfirm, procurement = false, prices }) {
  const [draft, setDraft] = useState({});
  const [search, setSearch] = useState("");
  const items = (procurement ? order.items.map(item=>({...item,toPrepareQty:item.qty})) : order.items)
    .filter(item => Number(item.toPrepareQty) > 0);
  const values = preparationQuantities(items, draft);
  const selected = items.filter(item => Number(draft[item.id]) > 0).length;
  const all = items.length > 0 && items.every(item => Number(draft[item.id]) === Number(item.toPrepareQty));
  const query = search.trim().toLowerCase();
  const filtered = items.filter(item => [item.name, item.idCode].some(value => String(value ?? "").toLowerCase().includes(query)));
  const setQty = (id, value) => setDraft(previous => ({ ...previous, [id]: value }));

  return <form className="oh-preparation-form" onSubmit={event => {
    event.preventDefault();
    if (!busy && values && selected) onConfirm(order, values);
  }}>
    <div className="oh-preparation-heading"><strong>{procurement ? "Purchase components" : "Prepare components"}</strong></div>
    <div className="oh-preparation-scroll">
      {!procurement && order.procurement?.sentAt ? <p className="oh-preparation-code">
        Only confirm quantities physically in Warehouse. Matching purchases will be marked Delivered.
      </p> : null}
      <OrderQuantitySearch value={search} onChange={setSearch} disabled={busy}/>
      <OrderQuantitySummary selected={selected} total={items.length} checked={all} disabled={busy || !items.length}
        label={procurement ? "Purchase all" : "Prepare all"} onChange={checked => setDraft(checked ? Object.fromEntries(items.map(item => [item.id, fmt(item.toPrepareQty)])) : {})}/>
      <div className="oh-preparation-list">{filtered.map(item => {
        const limit = Number(item.toPrepareQty);
        const unit = procurement ? procurementUnitPrice(prices,item.id) : null;
        return <OrderQuantityRow key={item.id} name={item.name} url={item.url} code={String(item.idCode ?? "").trim()}
          pricingNote={procurement && prices ? "Unit: "+(unit === null ? "—" : procurementMoney(unit)) : null}
          checked={Number(draft[item.id]) > 0} disabled={busy} checkboxLabel={`Select ${item.name} for ${procurement ? "purchase" : "preparation"}`}
          onToggle={checked => setQty(item.id, checked ? fmt(limit) : "")}
          limit={limit} limitLabel="Required" limitDisplay={fmt(limit)}
          inputLabel={procurement ? "Purchased" : "Available"} inputAriaLabel={`${procurement ? "Purchased" : "Available"} quantity for ${item.name}`}
          value={draft[item.id] ?? ""} invalid={Number(draft[item.id]) > limit || Number(draft[item.id]) < 0}
          onValueChange={value => setQty(item.id, value)}/>;
      })}{!filtered.length ? <p>No components found.</p> : null}</div>
      {!values ? <p className="oh-error" role="alert">Enter a valid quantity within the remaining balance (up to 6 decimal places).</p> : null}
    </div>
    <OrderQuantityFooter error={error} busy={busy} disabled={!values || !selected} onCancel={onCancel}
      submitLabel={procurement ? "Confirm purchase" : "Confirm ready"} busyLabel="Saving…"/>
  </form>;
}
