"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HANDOFF_LABELS } from "../../lib/order-handoff-policy.mjs";

const tabsFor = mode => mode === "accounts"
  ? [["all","All"],["pending_accounts","Pending"],["approved","Approved"]]
  : [["all","All"],["preparing","To Prepare"],["ready","Ready"],["collected","Collected"]];
const money = value => "EGP " + (Number(value) || 0).toLocaleString("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = value => {
  const parsed = new Date(value || "");
  return Number.isFinite(parsed.getTime()) ? new Intl.DateTimeFormat("en-GB", { day:"2-digit",month:"short",year:"numeric",timeZone:"Africa/Cairo" }).format(parsed) : "—";
};
const auditDate = value => { const d = new Date(value || ""); return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat("en-GB", {day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",timeZone:"Africa/Cairo"}).format(d) : "—"; };
const stage = order => ["pending_accounts","preparing","ready","collected"].indexOf(order.state);
const titleFor = order => HANDOFF_LABELS[order.state] || order.state;
const total = order => order.items.reduce((sum,item) => sum + Math.abs(Number(item.qty)||0)*Math.abs(Number(item.unitPrice)||0),0);
const safeUrl = value => { try { const u = new URL(value); return ["https:","http:"].includes(u.protocol) ? u.href : ""; } catch { return ""; } };
async function readResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function CartIcon() {
  return <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 3h3l3 13h11l3-9H6"/><circle cx="9" cy="21" r="1"/><circle cx="18" cy="21" r="1"/></svg>;
}
function OrderDetail({ order, mode, canAct, busy, error, onClose, onConfirm }) {
  const [confirming, setConfirming] = useState(false);
  const isAction = mode === "accounts" ? order.state === "pending_accounts" : order.state === "preparing";
  const currentStage = stage(order);
  const actionLabel = mode === "accounts" ? "Approve" : "Mark as Ready for Pickup";
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = event => { if (event.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown",onKey);
    return () => document.removeEventListener("keydown",onKey);
  },[onClose,busy]);
  useEffect(() => { const previous = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = previous; }; }, []);
  return createPortal(<div className="oh-overlay" onClick={() => !busy && onClose()}>
    <section className="oh-dialog" role="dialog" aria-modal="true" aria-label={`Order ORD-${order.orderNumber}`} onClick={e=>e.stopPropagation()}>
      <button ref={closeRef} type="button" className="oh-close" aria-label="Close order" disabled={busy} onClick={onClose}>×</button>
      <div className="oh-dialog-icon"><CartIcon/></div>
      <h2>ORD-{order.orderNumber}</h2>
      <div className="oh-owner">{order.owner || "Unknown user"} · {order.type}</div>
      <div className="oh-metadata">{[["Created date",date(order.created)],["Delivery date",date(order.delivery)],["Components",order.items.length],["Priority",order.priority||"Normal"]].map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div>
      <div className="oh-steps" aria-label={titleFor(order)}>
        {["Review","Accounts","Warehouse","Operations"].map((label,i)=><div className={i<=currentStage+1?"oh-step oh-step-done":"oh-step"} key={label}><span>{i<=currentStage?"✓":i+1}</span><small>{label}</small></div>)}
      </div>
      <div role="status" className={`oh-status oh-${order.state}`}>{titleFor(order)}</div>
      <div className="oh-reason"><strong>REASON</strong><span dir="auto">{order.reason||"—"}</span></div>
      <div className="oh-components">{order.items.map(item=><div className="oh-component" key={item.id}><div><strong>{item.name}{safeUrl(item.url) ? <> <a href={safeUrl(item.url)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${item.name}`}>↗</a></> : null}</strong>{mode==="accounts" ? <small>Unit: {money(item.unitPrice)} · Total: {money(Math.abs(Number(item.qty)||0)*Math.abs(Number(item.unitPrice)||0))}</small>:null}</div><div className="oh-qty"><small>QTY</small><strong>{Math.abs(Number(item.qty)||0)}</strong></div></div>)}</div>
      {mode==="accounts" ? <div className="oh-total"><strong>Grand Total</strong><strong>{money(total(order))}</strong></div>:null}
      {order.accountsAt ? <div className="oh-audit"><strong>✓ Approved by Accounts</strong><span>{order.accountsBy} · {auditDate(order.accountsAt)}</span></div>:null}
      {order.warehouseAt ? <div className="oh-audit"><strong>✓ Ready for Pickup</strong><span>{order.warehouseBy} · {auditDate(order.warehouseAt)}</span></div>:null}
      {order.collectedAt ? <div className="oh-audit"><strong>✓ Collected by Operations</strong><span>{auditDate(order.collectedAt)}</span></div>:null}
      {error ? <p className="oh-error" role="alert">{error}</p>:null}
      {isAction && canAct ? confirming ? <div className="oh-confirm"><strong>{mode==="accounts"?"Confirm financial approval?":"Confirm every approved component is ready?"}</strong><div><button type="button" disabled={busy} onClick={()=>setConfirming(false)}>Cancel</button><button type="button" className="oh-primary" disabled={busy} onClick={()=>onConfirm(order)}>{busy?"Saving…":"Confirm"}</button></div></div> : <button type="button" className="oh-primary" onClick={()=>setConfirming(true)} disabled={busy}>{actionLabel}</button> : null}
    </section>
  </div>, document.body);
}
export default function OrderHandoffClient({ mode, initial }) {
  const [orders,setOrders]=useState(initial.orders||[]);
  const [selected,setSelected]=useState(null);
  const [tab,setTab]=useState("all");
  const [query,setQuery]=useState("");
  const [next,setNext]=useState(initial.nextCursor||null);
  const [canAct,setCanAct]=useState(initial.canAct===true);
  const [error,setError]=useState(initial.error||"");
  const [modalError,setModalError]=useState("");
  const [notice,setNotice]=useState("");
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState(false);
  const listVersion=useRef(0);
  async function refresh({ nextTab=tab, nextQuery=query, cursor=null, append=false }={}) {
    const version=++listVersion.current;
    setLoading(true); setError("");
    try {
      const p=new URLSearchParams({mode,tab:nextTab,q:nextQuery});
      if(cursor) p.set("cursor",String(cursor));
      const data=await readResponse(await fetch(`/next/api/orders/handoff?${p}`, {credentials:"include",cache:"no-store"}));
      if(version!==listVersion.current)return;
      setOrders(old=>append?[...old,...data.orders.filter(x=>!old.some(y=>y.orderNumber===x.orderNumber))]:data.orders);
      setNext(data.nextCursor||null);setCanAct(data.canAct===true);
    } catch(e) { if(version===listVersion.current){setError(e.message);setOrders([]);setNext(null);setCanAct(false);} }
    finally {if(version===listVersion.current)setLoading(false);}
  }
  async function approve(order) {
    if(busy)return;
    setBusy(true);setModalError("");
    try {
      await readResponse(await fetch("/next/api/orders/handoff",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({mode,orderNumber:order.orderNumber,revision:order.revision})}));
      setSelected(null);setNotice(mode==="accounts"?"Approved — sent to Warehouse.":"Ready for Pickup — visible to Operations.");
      await refresh();
    } catch(e){setModalError(e.message);}
    finally {setBusy(false);}
  }
  return <div className="oh-workspace">
    <div className="oh-toolbar"><form onSubmit={e=>{e.preventDefault();refresh();}}><input value={query} maxLength={120} onChange={e=>setQuery(e.target.value)} aria-label="Search orders" placeholder="Search ORD, component, reason"/><button type="submit" disabled={loading}>Search</button></form><button type="button" title="Refresh orders" onClick={()=>refresh()} disabled={loading}>↻</button></div>
    <div className="oh-tabs" aria-label="Order status">{tabsFor(mode).map(([k,label])=><button key={k} type="button" aria-pressed={tab===k} className={tab===k?"oh-active":""} disabled={loading} onClick={()=>{setTab(k);refresh({nextTab:k});}}>{label}</button>)}</div>
    {notice ? <p className="oh-notice" role="status">{notice}</p>:null}
    {error ? <p role="alert" className="oh-error">{error}</p>:null}
    {loading&&!orders.length?<p>Loading orders…</p>:null}
    {!loading&&!orders.length&&!error?<div className="oh-empty">No orders in this view.</div>:null}
    <div className="oh-list">{orders.map(order=><button type="button" key={order.orderNumber} className="oh-card" onClick={()=>{setModalError("");setSelected(order);}}><span className="oh-card-icon"><CartIcon/></span><span className="oh-card-main"><strong>ORD-{order.orderNumber}</strong><small>{order.owner||"Unknown user"}</small><small>{order.type}{mode==="accounts"?` · ${money(total(order))}`:""}</small></span><span className={`oh-status oh-${order.state}`}>{titleFor(order)}</span></button>)}</div>
    {next?<button type="button" className="oh-load" disabled={loading} onClick={()=>refresh({cursor:next,append:true})}>{loading?"Loading…":"Load more"}</button>:null}
    {selected?<OrderDetail key={selected.orderNumber} order={selected} mode={mode} canAct={canAct} busy={busy} error={modalError} onClose={()=>{if(!busy)setSelected(null);}} onConfirm={approve}/>:null}
  </div>;
}
