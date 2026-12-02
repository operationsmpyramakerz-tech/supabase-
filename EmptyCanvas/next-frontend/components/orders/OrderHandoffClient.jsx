"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ConnectedOrderStatusTabs from "./ConnectedOrderStatusTabs";
import OrderTypeBadge from "./OrderTypeBadge";
import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderPriorityBadge from "./OrderPriorityBadge";
import AccountsOrderDetail from "./AccountsOrderDetail";
import OrdersEmptyState from "./OrdersEmptyState";
import OrdersListLoading from "./OrdersListLoading";
import UnifiedOrderCreatorPopover, { creatorPopoverPlacement } from "./UnifiedOrderCreatorPopover";
import { handoffDisplayState, handoffDisplayLabel } from "../../lib/order-handoff-view.mjs";

const tabsFor = mode => [
  { key: "all", label: "All", icon: "layers" },
  ...(mode === "accounts" ? [
    { key: "pending_accounts", label: "Pending", icon: "pause-circle" },
    { key: "approved", label: "Approved", icon: "check-circle" },
  ] : [
    { key: "preparing", label: "To Prepare", icon: "package" },
    { key: "ready", label: "Ready", icon: "check-circle" },
    { key: "collected", label: "Collected", icon: "truck" },
  ]),
];
const statusColors = {
  pending_accounts: ["#FFEDD5", "#9A3412", "#FED7AA"],
  preparing: ["#DBEAFE", "#1D4ED8", "#BFDBFE"],
  ready: ["#D1FAE5", "#065F46", "#A7F3D0"],
  collected: ["#D1FAE5", "#065F46", "#A7F3D0"],
  approved: ["#D1FAE5", "#065F46", "#A7F3D0"],
};
function statusStyle(order, mode) {
  const [bg, fg, border] = statusColors[handoffDisplayState(order.state, mode)] || ["#F3F4F6", "#374151", "#E5E7EB"];
  return { "--tag-bg": bg, "--tag-fg": fg, "--tag-border": border };
}
const stepIcons = [["Review", "eye"], ["Accounts", "activity"], ["Warehouse", "truck"], ["Operations", "home"]];
function useHeaderSearch(query, setQuery) {
  useEffect(() => {
    const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
    if (!input) return undefined;
    const previous = ["placeholder", "aria-label", "maxlength"].map(name => [name, input.getAttribute(name)]);
    input.placeholder = "Search ORD, component, reason";
    input.setAttribute("aria-label", "Search orders");
    input.maxLength = 120;
    input.value = "";
    const listener = event => setQuery(String(event.target.value || "").slice(0,120));
    input.addEventListener("input", listener);
    return () => {
      input.removeEventListener("input", listener);
      previous.forEach(([name, value]) => value === null ? input.removeAttribute(name) : input.setAttribute(name, value));
      input.value = "";
    };
  }, [setQuery]);
  useEffect(() => {
    const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
    if (input && input.value !== query) input.value = query;
  }, [query]);
}
const money = value => "EGP " + (Number(value) || 0).toLocaleString("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = value => {
  const parsed = new Date(value || "");
  return Number.isFinite(parsed.getTime()) ? new Intl.DateTimeFormat("en-GB", { day:"2-digit",month:"short",year:"numeric",timeZone:"Africa/Cairo" }).format(parsed) : "—";
};
const auditDate = value => { const d = new Date(value || ""); return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat("en-GB", {day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",timeZone:"Africa/Cairo"}).format(d) : "—"; };
const stage = order => ["pending_accounts","preparing","ready","collected"].indexOf(order.state);
const titleFor = (order, mode) => handoffDisplayLabel(order.state, mode);
const total = order => order.items.reduce((sum,item) => sum + Math.abs(Number(item.qty)||0)*Math.abs(Number(item.unitPrice)||0),0);
const safeUrl = value => { try { const u = new URL(value); return ["https:","http:"].includes(u.protocol) ? u.href : ""; } catch { return ""; } };
async function readResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function OrderDetail({ order, mode, canAct, busy, error, onClose, onConfirm }) {
  const [confirming, setConfirming] = useState(false);
  const [componentQuery, setComponentQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const matchingItems = order.items.filter(item => String(item.name || "").toLowerCase().includes(componentQuery.trim().toLowerCase()));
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
      <header className="oh-dialog-header">
        <div className="oh-dialog-icon"><OrderTypeBadge type={order.type}/></div>
        <h2>ORD-{order.orderNumber}</h2>
        <button ref={closeRef} type="button" className="oh-close" aria-label="Close order" disabled={busy} onClick={onClose}><ClassicOrderIcon name="x"/></button>
      </header>
      <div className="oh-dialog-scroll">
      <div className="oh-tools">
        <button type="button" className="oh-search-toggle" aria-label="Search components" aria-expanded={searchOpen} onClick={()=>{setSearchOpen(!searchOpen);setComponentQuery("");}}><ClassicOrderIcon name={searchOpen ? "x" : "search"}/></button>
        {searchOpen ? <input autoFocus aria-label="Search components" placeholder="Search components" value={componentQuery} onChange={event=>setComponentQuery(event.target.value)}/> : null}
      </div>
      <div className="oh-owner">{order.owner || "Unknown user"} · {order.type}</div>
      <div className="oh-metadata">{[["Created date",date(order.created)],["Delivery date",date(order.delivery)],["Components",order.items.length],["Priority",<OrderPriorityBadge value={order.priority||"Normal"}/>]].map(([k,v])=><div key={k}><small>{k}</small>{k==="Priority"?v:<strong>{v}</strong>}</div>)}</div>
      <div className="oh-steps" aria-label={titleFor(order, mode)}>
        {stepIcons.map(([label, icon],i)=><div className="oh-step-unit" key={label}>
          {i>0 ? <span className={i<=currentStage+1?"oh-step-line oh-step-line-done":"oh-step-line"} aria-hidden="true"/> : null}
          <span className={i<=currentStage+1 ? "oh-step oh-step-done" : "oh-step"} title={label} aria-label={label}><ClassicOrderIcon name={icon}/></span>
        </div>)}
      </div>
      <div role="status" className={`oh-status oh-${handoffDisplayState(order.state, mode)}`}>{titleFor(order, mode)}</div>
      <div className="oh-reason"><strong>REASON</strong><span dir="auto">{order.reason||"—"}</span></div>
      <div className="oh-components">{!matchingItems.length ? <p className="oh-component-empty">No matching components.</p> : null}{matchingItems.map(item=><div className="oh-component" key={item.id}><div><strong>{item.name}{safeUrl(item.url) ? <> <a href={safeUrl(item.url)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${item.name}`}><ClassicOrderIcon name="external-link"/></a></> : null}</strong>{mode==="accounts" ? <small>Unit: {money(item.unitPrice)} · Total: {money(Math.abs(Number(item.qty)||0)*Math.abs(Number(item.unitPrice)||0))}</small>:null}</div><div className="oh-qty"><small>QTY</small><strong>{Math.abs(Number(item.qty)||0)}</strong></div></div>)}</div>
      {mode==="accounts" ? <div className="oh-total"><strong>Grand Total</strong><strong>{money(total(order))}</strong></div>:null}
      {order.accountsAt ? <div className="oh-audit"><strong>✓ Approved by Accounts</strong><span>{order.accountsBy} · {auditDate(order.accountsAt)}</span></div>:null}
      {order.warehouseAt ? <div className="oh-audit"><strong>✓ Ready for Pickup</strong><span>{order.warehouseBy} · {auditDate(order.warehouseAt)}</span></div>:null}
      {order.collectedAt ? <div className="oh-audit"><strong>✓ Collected by Operations</strong><span>{auditDate(order.collectedAt)}</span></div>:null}
      {error ? <p className="oh-error" role="alert">{error}</p>:null}
      {isAction && canAct ? confirming ? <div className="oh-confirm"><strong>{mode==="accounts"?"Confirm financial approval?":"Confirm every approved component is ready?"}</strong><div><button type="button" disabled={busy} onClick={()=>setConfirming(false)}>Cancel</button><button type="button" className="oh-primary" disabled={busy} onClick={()=>onConfirm(order)}>{busy?"Saving…":"Confirm"}</button></div></div> : <button type="button" className="oh-primary" onClick={()=>setConfirming(true)} disabled={busy}>{actionLabel}</button> : null}
      </div>
    </section>
  </div>, document.body);
}
export default function OrderHandoffClient({ mode, initial }) {
  const [orders,setOrders]=useState(initial.orders||[]);
  const [selected,setSelected]=useState(null);
  const [creator,setCreator]=useState(null);
  const [tab,setTab]=useState("all");
  const [query,setQuery]=useState("");
  const [next,setNext]=useState(initial.nextCursor||null);
  const [canAct,setCanAct]=useState(initial.canAct===true);
  const [permissions,setPermissions]=useState(initial.permissions||{});
  const [opening,setOpening]=useState(null);
  const detailVersion=useRef(0);
  const canOpen = mode !== "accounts" || permissions.view_details === true;
  const [error,setError]=useState(initial.error||"");
  const [modalError,setModalError]=useState("");
  const [notice,setNotice]=useState("");
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState(false);
  const listVersion=useRef(0);
  const loadedFilter=useRef(JSON.stringify(["all",""]));
  useHeaderSearch(query,setQuery);
  useEffect(() => {
    const filter=JSON.stringify([tab, query.trim()]);
    if (loadedFilter.current === filter) return undefined;
    const timer=setTimeout(() => {
      loadedFilter.current=filter;
      refresh({nextTab:tab,nextQuery:query.trim()});
    },250);
    return () => clearTimeout(timer);
  },[tab,query]);

  async function refresh({ nextTab=tab, nextQuery=query, cursor=null, append=false }={}) {
    const version=++listVersion.current;
    loadedFilter.current=JSON.stringify([nextTab,nextQuery.trim()]);
    setLoading(true); setError("");
    try {
      const p=new URLSearchParams({mode,tab:nextTab,q:nextQuery});
      if(cursor) p.set("cursor",String(cursor));
      const data=await readResponse(await fetch(`/next/api/orders/handoff?${p}`, {credentials:"include",cache:"no-store"}));
      if(version!==listVersion.current)return;
      setOrders(old=>append?[...old,...data.orders.filter(x=>!old.some(y=>y.orderNumber===x.orderNumber))]:data.orders);
      setNext(data.nextCursor||null);setCanAct(data.canAct===true);
      if(mode==="accounts") {
        setPermissions(data.permissions||{});
        if(data.permissions?.view_details !== true) { ++detailVersion.current; setSelected(null); setOpening(null); }
      }
    } catch(e) { if(version===listVersion.current){setError(e.message);setOrders([]);setNext(null);setCanAct(false);if(mode==="accounts"){++detailVersion.current;setPermissions({});setSelected(null);setOpening(null);}} }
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
  const openOrder = async order => {
    if(!canOpen) return;
    setCreator(null);setModalError("");
    if(mode!=="accounts") {setSelected(order);return;}
    const version = ++detailVersion.current;
    setOpening(order.orderNumber);setError("");
    try {
      const data = await readResponse(await fetch(`/next/api/orders/accounts/details?number=${encodeURIComponent(order.orderNumber)}`, {credentials:"same-origin",cache:"no-store"}));
      if(version!==detailVersion.current) return;
      setPermissions(data.permissions||{});
      setCanAct(data.canAct===true && data.permissions?.approve===true);
      if(data.permissions?.view_details===true) setSelected(data.order);
    } catch(e) { if(version===detailVersion.current) setError(e.message); }
    finally { if(version===detailVersion.current) setOpening(null); }
  };
  const changeTab = key => {++detailVersion.current;setOpening(null);setCreator(null);setTab(key);refresh({nextTab:key,nextQuery:query.trim()});};
  return <section className="next-classic-orders-parity next-classic-operations-parity orders-workspace handoff-orders-workspace">
    {notice ? <div className="orders-parity-success" role="status"><ClassicOrderIcon name="check-circle"/>{notice}</div>:null}
    <ConnectedOrderStatusTabs tabs={tabsFor(mode)} active={tab} onChange={changeTab} label={mode==="accounts"?"Accounts Orders status":"Warehouse Orders status"}/>
    {error ? <div role="alert" className="oh-error"><p>{error}</p><button type="button" className="oh-retry" onClick={()=>refresh()} disabled={loading}>Retry</button></div>:null}
    <section className="operations-orders-list-surface">
      <div className="co-cards">
        {orders.map(order=><article key={order.orderNumber} className="co-card next-operations-order-card" role={canOpen?"button":undefined} tabIndex={canOpen?0:undefined} aria-disabled={!canOpen||undefined} aria-busy={opening===order.orderNumber||undefined} aria-label={canOpen?`Open ORD-${order.orderNumber}`:`ORD-${order.orderNumber}`} onClick={()=>openOrder(order)} onKeyDown={event=>{if(event.target===event.currentTarget&&(event.key==="Enter"||event.key===" ")){event.preventDefault();openOrder(order);}}}>
          <div className="co-top">
            <div className="co-main">
              <OrderTypeBadge type={order.type}/>
              <div className="orders-workspace-order-info">
                <div className="co-title">ORD-{order.orderNumber}</div>
                <div className="orders-workspace-user" title={order.owner||"Unknown user"}>{order.owner||"Unknown user"}</div>
              </div>
            </div>
            <div className="next-operations-card-head-actions">
              <div className="next-operations-card-status"><span className="co-status-btn" style={statusStyle(order, mode)}>{titleFor(order, mode)}</span></div>
              <button type="button" className="co-creator-btn next-operations-creator-btn" aria-label={`Created by ${order.owner||"Unknown user"}`} onClick={event=>{event.stopPropagation();setCreator({name:order.owner||"Unknown user",placement:creatorPopoverPlacement(event.currentTarget)});}}><span className="next-operations-creator-icon"><ClassicOrderIcon name="user"/></span></button>
            </div>
          </div>
        </article>)}
        {!orders.length && loading ? <OrdersListLoading/> : null}
        {!orders.length && !loading && !error ? <OrdersEmptyState/> : null}
      </div>
      {next ? <div className="orders-workspace-load-more"><button type="button" className="ro-action-btn ro-action-btn--light" disabled={loading} onClick={()=>refresh({cursor:next,append:true})}>{loading?"Loading…":"Load more orders"}</button></div> : null}
      <div className="oh-refresh-row"><button type="button" className="oh-refresh" aria-label="Refresh orders" disabled={loading} onClick={()=>refresh()}><ClassicOrderIcon name="rotate-ccw"/></button></div>
    </section>
    <UnifiedOrderCreatorPopover state={creator} onClose={()=>setCreator(null)}/>
    {opening!==null ? <div className="oh-opening" role="status">Loading order…</div> : null}
    {selected && mode==="accounts" && canOpen ? <AccountsOrderDetail key={selected.orderNumber} order={selected} permissions={permissions} canAct={canAct} busy={busy} error={modalError} onClose={()=>{if(!busy)setSelected(null);}} onConfirm={approve}/> :
      selected && mode!=="accounts" ? <OrderDetail key={selected.orderNumber} order={selected} mode={mode} canAct={canAct} busy={busy} error={modalError} onClose={()=>{if(!busy)setSelected(null);}} onConfirm={approve}/>:null}
  </section>;
}
