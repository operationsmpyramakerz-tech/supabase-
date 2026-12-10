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
import { warehouseTabOrder } from "../../lib/warehouse-preparation-policy.mjs";
import { HANDOFF_WORKSPACE_TABS, handoffDisplayState, handoffDisplayLabel } from "../../lib/order-handoff-view.mjs";

const tabsFor = mode => HANDOFF_WORKSPACE_TABS[mode];
const statusColors = {
  pending_accounts: ["#FFEDD5", "#9A3412", "#FED7AA"],
  preparing: ["#DBEAFE", "#1D4ED8", "#BFDBFE"],
  ready: ["#D1FAE5", "#065F46", "#A7F3D0"],
  collected: ["#D1FAE5", "#065F46", "#A7F3D0"],
  withdrawal_receiving: ["#DBEAFE", "#1D4ED8", "#BFDBFE"],
  withdrawal_received: ["#D1FAE5", "#065F46", "#A7F3D0"],
  withdrawal_closed: ["#D1FAE5", "#065F46", "#A7F3D0"],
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
  if (!response.ok) throw Object.assign(new Error(data.error || "Request failed."), { status: response.status });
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
  const detailRequest=useRef(null);
  function cancelDetails() {
    ++detailVersion.current;
    detailRequest.current?.abort();
    detailRequest.current=null;
    setOpening(null);
    setSelected(null);
  }
  useEffect(() => () => {
    ++detailVersion.current;
    detailRequest.current?.abort();
  }, []);
  const canOpen = permissions.view_details === true;
  const actionPermission = mode === "accounts" ? "approve" : "mark_ready";
  const [error,setError]=useState(initial.error||"");
  const [modalError,setModalError]=useState("");
  const [notice,setNotice]=useState("");
  const [loading,setLoading]=useState(false);
  const [displayedTab,setDisplayedTab]=useState(defaultTab);
  const [displayedFilter,setDisplayedFilter]=useState(JSON.stringify([defaultTab,""]));
  const [paginationError,setPaginationError]=useState("");
  const listPending=useRef(false);
  const currentFilter=JSON.stringify([tab,query.trim()]);
  const hasMore=next!=null && displayedFilter===currentFilter;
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
    const filter=JSON.stringify([nextTab,nextQuery.trim()]);
    if (append && (listPending.current || displayedFilter!==filter || !cursor || String(cursor)!==String(next))) return;
    const version=++listVersion.current;
    listPending.current=true;
    loadedFilter.current=filter;
    setLoading(true); setError(""); setPaginationError("");
    try {
      const p=new URLSearchParams({mode,tab:nextTab,q:nextQuery});
      if(cursor) p.set("cursor",String(cursor));
      const data=await readResponse(await fetch(`/next/api/orders/handoff?${p}`, {credentials:"include",cache:"no-store"}));
      if(version!==listVersion.current)return;
      if(!Array.isArray(data.orders) || (append && data.nextCursor!=null && Number(data.nextCursor)>=Number(cursor))) throw new Error("Invalid order page.");
      setOrders(old=>append?[...new Map([...old,...data.orders].map(order=>[String(order.orderNumber),order])).values()]:data.orders);
      setDisplayedTab(nextTab);
      setDisplayedFilter(filter);
      setNext(data.nextCursor||null);setCanAct(data.canAct===true);
      setPermissions(data.permissions||{});
      if(data.permissions?.view_details !== true) cancelDetails();
    } catch(e) {
      if(version===listVersion.current) {
        if(append && e.status!==401 && e.status!==403) setPaginationError(e.message || "Failed to load more orders.");
        else {setError(e.message);setDisplayedTab(nextTab);setDisplayedFilter(filter);setOrders([]);setNext(null);setCanAct(false);setPermissions({});cancelDetails();}
      }
    } finally {if(version===listVersion.current){listPending.current=false;setLoading(false);}}
  }
  async function approve(order, quantities) {
    if(busy)return;
    setBusy(true);setModalError("");
    try {
      const returns = mode === "warehouse" && order.withdrawalReturn === true;
      const url = returns ? "/next/api/orders/warehouse/withdrawal-receive" : "/next/api/orders/handoff";
      await readResponse(await fetch(url,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({mode,orderNumber:order.orderNumber,revision:order.revision,...(mode==="warehouse"?{quantities}:{})})}));
      setSelected(null);setNotice(returns ? "Warehouse receipt recorded." : mode==="accounts"?"Approved — sent to Warehouse.":"Selected quantities prepared — visible to Operations.");
      await refresh();
    } catch(e){setModalError(e.message);}
    finally {setBusy(false);}
  }
  const sendingReferral = useRef(false);
  async function sendToProcurement(order) {
    if (busy || sendingReferral.current) return false;
    sendingReferral.current = true;
    setBusy(true); setModalError("");
    try {
      const result = await readResponse(await fetch("/next/api/orders/warehouse/send-to-procurement", {
        method: "POST", credentials: "same-origin", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({orderNumber: order.orderNumber, revision: order.revision, verified: true}),
      }));
      if (!result.sentAt) throw new Error("Could not confirm the referral.");
      setSelected(previous => previous?.orderNumber === order.orderNumber ?
        {...previous, procurement: {available: true, sentAt: result.sentAt}} : previous);
      setNotice("Shortages sent to Procurement.");
      return true;
    } catch (error) { setModalError(error.message); return false; }
    finally { sendingReferral.current = false; setBusy(false); }
  }
  const openOrder = async order => {
    if(!canOpen || busy || opening===order.orderNumber) return;
    setCreator(null);setModalError("");
    const version = ++detailVersion.current;
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    // Mount the actual sheet on the tap: only its card identity is visible
    // until the authorized, fresh response replaces these placeholders.
    setSelected({orderNumber:order.orderNumber,type:order.type,revision:order.revision,items:[]});
    setOpening(order.orderNumber);setError("");
    try {
      const data = await readResponse(await fetch(`/next/api/orders/${mode === "warehouse" ? "warehouse" : "accounts"}/details?number=${encodeURIComponent(order.orderNumber)}`, {credentials:"same-origin",cache:"no-store",signal:controller.signal}));
      if(version!==detailVersion.current) return;
      setPermissions(data.permissions||{});
      setCanAct(data.canAct===true && data.permissions?.[actionPermission]===true);
      if(data.permissions?.view_details!==true) { cancelDetails(); return; }
      if(String(data.order?.orderNumber)!==String(order.orderNumber) || !Array.isArray(data.order?.items)) throw new Error("Could not load order details.");
      const detail=mode==="warehouse"?warehouseTabOrder(data.order,tab):data.order;
      if(mode==="warehouse" && data.order.managedPreparation && !detail.items.length) throw new Error("This order has moved to another tab. Refresh the list.");
      setSelected(detail);
    } catch(e) {
      if(version===detailVersion.current) { setSelected(null); setError(e.message); }
    } finally {
      if(version===detailVersion.current) { detailRequest.current=null; setOpening(null); }
    }
  };
  const changeTab = key => {cancelDetails();setCreator(null);setTab(key);refresh({nextTab:key,nextQuery:query.trim()});};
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
        {!displayedOrders.length && !loading && !error && !hasMore ? <OrdersEmptyState/> : null}
      </div>
      {hasMore && paginationError ? <p role="alert" className="oh-error">{paginationError}</p> : null}
      {hasMore ? <div className="orders-workspace-load-more">
        <button type="button" className="ro-action-btn ro-action-btn--light" disabled={loading} onClick={()=>refresh({cursor:next,append:true})}>{loading?"Loading…":"Load more orders"}</button>
      </div> : null}
    </section>
    <UnifiedOrderCreatorPopover state={creator} onClose={()=>setCreator(null)}/>
    {selected && mode==="accounts" && canOpen ? <AccountsOrderDetail key={selected.orderNumber} order={selected} loading={opening!==null} permissions={permissions} canAct={canAct} busy={busy} error={modalError} onClose={()=>{if(!busy)cancelDetails();}} onConfirm={approve}/> :
      selected && mode==="warehouse" && canOpen ? <WarehouseOrderDetail key={selected.orderNumber} order={selected} loading={opening!==null} permissions={permissions} canAct={canAct} busy={busy} error={modalError} onClose={()=>{if(!busy)cancelDetails();}} onConfirm={approve} onSendToProcurement={sendToProcurement} onClearError={()=>setModalError("")}/>:null}
  </section>;
}
