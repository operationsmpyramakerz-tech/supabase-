"use client";
import { useEffect, useRef, useState } from "react";
import ConnectedOrderStatusTabs from "./ConnectedOrderStatusTabs";
import OperationsTabMotion from "./OperationsTabMotion";
import useOrderTabListMotion from "./useOrderTabListMotion";
import OrderTypeBadge from "./OrderTypeBadge";
import ClassicOrderIcon from "./ClassicOrderIcon";
import AccountsOrderDetail from "./AccountsOrderDetail";
import WarehouseOrderDetail from "./WarehouseOrderDetail";
import OrdersEmptyState from "./OrdersEmptyState";
import OrdersListLoading from "./OrdersListLoading";
import UnifiedOrderCreatorPopover, { creatorPopoverPlacement } from "./UnifiedOrderCreatorPopover";
import { HANDOFF_WORKSPACE_TABS, handoffDisplayState, handoffDisplayLabel } from "../../lib/order-handoff-view.mjs";

const tabsFor = mode => HANDOFF_WORKSPACE_TABS[mode];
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
const titleFor = (order, mode) => handoffDisplayLabel(order.state, mode);
async function readResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
export default function OrderHandoffClient({ mode, initial }) {
  const tabs = tabsFor(mode);
  const defaultTab = tabs[0].key;
  const [orders,setOrders]=useState(initial.orders||[]);
  const [selected,setSelected]=useState(null);
  const [creator,setCreator]=useState(null);
  const [tab,setTab]=useState(defaultTab);
  const tabListMotion = useOrderTabListMotion(tab, tabs);
  const [query,setQuery]=useState("");
  const [next,setNext]=useState(initial.nextCursor||null);
  const [canAct,setCanAct]=useState(initial.canAct===true);
  const [permissions,setPermissions]=useState(initial.permissions||{});
  const [opening,setOpening]=useState(null);
  const detailVersion=useRef(0);
  const canOpen = permissions.view_details === true;
  const actionPermission = mode === "accounts" ? "approve" : "mark_ready";
  const [error,setError]=useState(initial.error||"");
  const [modalError,setModalError]=useState("");
  const [notice,setNotice]=useState("");
  const [loading,setLoading]=useState(false);
  const [displayedTab,setDisplayedTab]=useState(defaultTab);
  // Do not animate the previous tab’s cards into the newly selected tab.
  const displayedOrders=displayedTab === tab ? orders : [];
  const [busy,setBusy]=useState(false);
  const listVersion=useRef(0);
  const loadedFilter=useRef(JSON.stringify([defaultTab,""]));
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
      setDisplayedTab(nextTab);
      setNext(data.nextCursor||null);setCanAct(data.canAct===true);
      setPermissions(data.permissions||{});
      if(data.permissions?.view_details !== true) { ++detailVersion.current; setSelected(null); setOpening(null); }
    } catch(e) { if(version===listVersion.current){setError(e.message);setDisplayedTab(nextTab);setOrders([]);setNext(null);setCanAct(false);++detailVersion.current;setPermissions({});setSelected(null);setOpening(null);} }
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
    const version = ++detailVersion.current;
    setOpening(order.orderNumber);setError("");
    try {
      const data = await readResponse(await fetch(`/next/api/orders/${mode === "warehouse" ? "warehouse" : "accounts"}/details?number=${encodeURIComponent(order.orderNumber)}`, {credentials:"same-origin",cache:"no-store"}));
      if(version!==detailVersion.current) return;
      setPermissions(data.permissions||{});
      setCanAct(data.canAct===true && data.permissions?.[actionPermission]===true);
      if(data.permissions?.view_details===true) setSelected(data.order);
    } catch(e) { if(version===detailVersion.current) setError(e.message); }
    finally { if(version===detailVersion.current) setOpening(null); }
  };
  const changeTab = key => {++detailVersion.current;setOpening(null);setCreator(null);setTab(key);refresh({nextTab:key,nextQuery:query.trim()});};
  return <section className="next-classic-orders-parity next-classic-operations-parity orders-workspace handoff-orders-workspace">
    {notice ? <div className="orders-parity-success" role="status"><ClassicOrderIcon name="check-circle"/>{notice}</div>:null}
    <OperationsTabMotion active={tab} tabs={tabs}>
      <ConnectedOrderStatusTabs tabs={tabs} active={tab} onChange={changeTab} label={mode==="accounts"?"Accounts Orders status":"Warehouse Orders status"}/>
    </OperationsTabMotion>
    {error ? <div role="alert" className="oh-error"><p>{error}</p><button type="button" className="oh-retry" onClick={()=>refresh()} disabled={loading}>Retry</button></div>:null}
    <section className="operations-orders-list-surface">
      <div key={tab} ref={tabListMotion.ref} className={`co-cards ${tabListMotion.className}`}>
        {displayedOrders.map(order=><article key={order.orderNumber} className="co-card next-operations-order-card" role={canOpen?"button":undefined} tabIndex={canOpen?0:undefined} aria-disabled={!canOpen||undefined} aria-busy={opening===order.orderNumber||undefined} aria-label={canOpen?`Open ORD-${order.orderNumber}`:`ORD-${order.orderNumber}`} onClick={()=>openOrder(order)} onKeyDown={event=>{if(event.target===event.currentTarget&&(event.key==="Enter"||event.key===" ")){event.preventDefault();openOrder(order);}}}>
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
        {!displayedOrders.length && loading ? <OrdersListLoading/> : null}
        {!displayedOrders.length && !loading && !error ? <OrdersEmptyState/> : null}
      </div>
      {next ? <div className="orders-workspace-load-more"><button type="button" className="ro-action-btn ro-action-btn--light" disabled={loading} onClick={()=>refresh({cursor:next,append:true})}>{loading?"Loading…":"Load more orders"}</button></div> : null}
      <div className="oh-refresh-row"><button type="button" className="oh-refresh" aria-label="Refresh orders" disabled={loading} onClick={()=>refresh()}><ClassicOrderIcon name="rotate-ccw"/></button></div>
    </section>
    <UnifiedOrderCreatorPopover state={creator} onClose={()=>setCreator(null)}/>
    {opening!==null ? <div className="oh-opening" role="status">Loading order…</div> : null}
    {selected && mode==="accounts" && canOpen ? <AccountsOrderDetail key={selected.orderNumber} order={selected} permissions={permissions} canAct={canAct} busy={busy} error={modalError} onClose={()=>{if(!busy)setSelected(null);}} onConfirm={approve}/> :
      selected && mode==="warehouse" && canOpen ? <WarehouseOrderDetail key={selected.orderNumber} order={selected} permissions={permissions} canAct={canAct} busy={busy} error={modalError} onClose={()=>{if(!busy)setSelected(null);}} onConfirm={approve}/>:null}
  </section>;
}
