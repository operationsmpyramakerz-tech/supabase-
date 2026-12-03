"use client";
import { useState } from "react";
import ClassicOrderIcon from "./ClassicOrderIcon";
import { preparationQuantities } from "../../lib/warehouse-preparation-policy.mjs";

const fmt=n=>String(Math.round((Number(n)||0)*1e6)/1e6);
export default function WarehousePreparationForm({order,busy,error,onCancel,onConfirm}) {
  const [draft,setDraft]=useState({});
  const [search,setSearch]=useState("");
  const items=order.items.filter(item=>Number(item.toPrepareQty)>0);
  const values=preparationQuantities(items,draft);
  const selected=values?Object.keys(values).length:0;
  const all=items.length>0&&items.every(item=>Number(draft[item.id])===Number(item.toPrepareQty));
  const filtered=items.filter(item=>String(item.name||"").toLowerCase().includes(search.trim().toLowerCase()));
  const setQty=(id,value)=>setDraft(prev=>({...prev,[id]:value}));
  return <form className="oh-preparation-form" onSubmit={event=>{event.preventDefault();if(!busy&&selected)onConfirm(order,values);}}>
    <div className="oh-preparation-heading"><span className="oh-preparation-icon"><ClassicOrderIcon name="package"/></span><div><strong>Prepare components</strong><small>Select the quantities ready for pickup.</small></div></div>
    <div className="oh-preparation-scroll">
      <input type="search" className="co-submodal-input oh-preparation-search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Search components…" aria-label="Search components" disabled={busy} onKeyDown={event=>{if(event.key==="Enter")event.preventDefault();}}/>
      <div className="oh-preparation-summary"><strong>Components</strong><label><input type="checkbox" checked={all} disabled={busy||!items.length} onChange={event=>setDraft(event.target.checked?Object.fromEntries(items.map(item=>[item.id,fmt(item.toPrepareQty)])):{})}/> Prepare all</label><span>{selected}/{items.length}</span></div>
      <div className="oh-preparation-list">{filtered.map(item=>{
        const limit=Number(item.toPrepareQty), full=Number(draft[item.id])===limit;
        return <div key={item.id} className="oh-preparation-row">
          <label className="oh-preparation-check"><input type="checkbox" checked={full} disabled={busy} onChange={event=>setQty(item.id,event.target.checked?fmt(limit):"")} aria-label={`Prepare all remaining ${item.name}`}/></label>
          <div className="oh-preparation-name"><strong>{item.name}</strong><small>Prepared {fmt(item.preparedQty)} · Remaining {fmt(limit)}</small></div>
          <label className="oh-preparation-qty"><span>Ready now</span><input type="number" min="0" max={limit} step="any" inputMode="decimal" value={draft[item.id]??""} disabled={busy} onChange={event=>setQty(item.id,event.target.value)} placeholder="0" aria-label={`Ready quantity for ${item.name}`}/></label>
        </div>;
      })}{!filtered.length?<p>No components found.</p>:null}</div>
      {!values?<p className="oh-error" role="alert">Enter a valid quantity within the remaining balance (up to 6 decimal places).</p>:null}
    </div>
    <footer className="oh-action-footer oh-preparation-actions">{error?<p className="oh-error" role="alert">{error}</p>:null}<div><button type="button" className="oh-cancel" disabled={busy} onClick={onCancel}>Cancel</button><button type="submit" className="oh-primary" disabled={busy||!selected}>{busy?"Saving…":"Confirm ready"}</button></div></footer>
  </form>;
}
