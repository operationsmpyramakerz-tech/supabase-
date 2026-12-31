"use client";

import { useState } from "react";
import { OrderQuantityFooter, OrderQuantitySearch } from "./OrderQuantityFormParts";
import { availabilityQuantities } from "../../lib/warehouse-preparation-policy.mjs";

const fmt = new Intl.NumberFormat("en-US",{maximumFractionDigits:6});
export default function WarehouseAvailabilityForm({order,busy,error,onCancel,onConfirm}) {
  const [draft,setDraft]=useState({});
  const [search,setSearch]=useState("");
  const items=order.items;
  const values=availabilityQuantities(items,draft);
  const reviewed=items.filter(item=>draft[item.id]!=null && String(draft[item.id]).trim()!=="").length;
  const filtered=items.filter(item=>[item.name,item.idCode].some(value=>String(value??"").toLowerCase().includes(search.trim().toLowerCase())));
  const all=value=>setDraft(Object.fromEntries(items.map(item=>[item.id,String(value(item))])));
  return <form className="oh-preparation-form" onSubmit={event=>{
    event.preventDefault();
    if(!busy && values) onConfirm(order,values);
  }}>
    <div className="oh-preparation-heading"><strong>Warehouse availability</strong></div>
    <div className="oh-preparation-scroll">
      <p className="oh-preparation-code">Set aside physically available items. Confirm the available quantity for every component; the remaining balance needs purchase. Accounts must approve before pickup or procurement.</p>
      <OrderQuantitySearch value={search} onChange={setSearch} disabled={busy}/>
      <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",margin:"10px 0"}}>
        <button type="button" disabled={busy} className="ro-action-btn ro-action-btn--light" onClick={()=>all(item=>Math.abs(Number(item.qty)))}>All ready</button>
        <button type="button" disabled={busy} className="ro-action-btn ro-action-btn--light" onClick={()=>all(()=>0)}>None ready</button>
        <strong style={{marginInlineStart:"auto",fontSize:13}}>{reviewed}/{items.length} reviewed</strong>
      </div>
      <div className="oh-preparation-list">{filtered.map(item=>{
        const limit=Math.abs(Number(item.qty));
        const raw=draft[item.id]??"";
        const n=raw===""?null:Number(raw);
        const invalid=n!==null && (!Number.isFinite(n)||n<0||n>limit||Math.abs(n*1e6-Math.round(n*1e6))>1e-5);
        return <div key={item.id} style={{border:"1px solid #d1d5db",borderRadius:15,padding:12,background:"#fff",marginBottom:8}}>
          <strong dir="auto" style={{display:"block",marginBottom:5}}>{item.name}</strong>
          {item.idCode ? <small>{item.idCode}</small> : null}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",alignItems:"center",gap:8,marginTop:8}}>
            <div><small>Required</small><strong style={{display:"block"}}>{fmt.format(limit)}</strong></div>
            <label style={{minWidth:0,color:"#166534",fontWeight:700,fontSize:12}}>Ready
              <input type="number" inputMode="decimal" min="0" max={limit} step="any" aria-label={"Ready quantity for "+item.name}
                value={raw} disabled={busy} aria-invalid={invalid} onChange={event=>setDraft(previous=>({...previous,[item.id]:event.target.value}))}
                style={{display:"block",boxSizing:"border-box",width:"100%",border:"1px solid "+(invalid?"#dc2626":"#16a34a"),borderRadius:9,padding:"8px 6px",font:"inherit",fontSize:16,color:"#166534"}}/>
            </label>
            <div style={{color:"#9a3412",background:"#ffedd5",borderRadius:9,padding:"6px 8px"}}><small>To purchase</small><strong style={{display:"block"}}>{n===null||invalid?"—":fmt.format(limit-n)}</strong></div>
          </div>
        </div>;
      })}{!filtered.length ? <p>No components found.</p> : null}</div>
    </div>
    <OrderQuantityFooter error={error} busy={busy} disabled={!values} onCancel={onCancel} submitLabel="Send to Accounts" busyLabel="Saving…"/>
  </form>;
}
